use crate::ServicesExt;
use crate::commands::entity_response::ConversationInfoResponse;
use meridian_core::agent::{parse_stored_tool_calls, sub_agents::SubAgentKind as CoreSubAgentKind};
use meridian_core::db;
use meridian_core::db::entity::message as message_entity;
use meridian_core::db::models::turn::{TurnPhase as CoreTurnPhase, TurnStatus as CoreTurnStatus};
use meridian_core::db::sea::DbErr;
use meridian_core::db::sea::cap::{Db, Snapshot, WriteTx};
use meridian_core::db::sea::ops::{conversation as conversation_ops, message as message_ops};
use meridian_core::events::{
    AutoReviewAuthorization as CoreAutoReviewAuthorization, AutoReviewEvidence as CoreAutoReviewEvidence,
    AutoReviewOutcome as CoreAutoReviewOutcome, AutoReviewRisk as CoreAutoReviewRisk,
    AutoReviewStage as CoreAutoReviewStage, AutoReviewVerdict as CoreAutoReviewVerdict, ToolOutcome as CoreToolOutcome,
};
use meridian_core::workspace::reference::MessageContextKind as CoreMessageContextKind;

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ToolCallKind {
    Function,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MessageRole {
    User,
    Assistant,
    Tool,
    Context,
}

impl From<db::models::message::MessageRole> for MessageRole {
    fn from(role: db::models::message::MessageRole) -> Self {
        match role {
            db::models::message::MessageRole::User => Self::User,
            db::models::message::MessageRole::Assistant => Self::Assistant,
            db::models::message::MessageRole::Tool => Self::Tool,
            db::models::message::MessageRole::Context => Self::Context,
        }
    }
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct ToolCallFunctionResponse {
    pub name: String,
    pub arguments: String,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct ToolCallInfoResponse {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: ToolCallKind,
    pub function: ToolCallFunctionResponse,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct UploadedImageResponse {
    pub url: String,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct UploadedFileResponse {
    pub url: String,
    pub mime_type: String,
    pub name: String,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum UploadFileResponse {
    ImageUrl { image_url: UploadedImageResponse },
    File { file: UploadedFileResponse },
}

impl UploadFileResponse {
    pub fn from_stored(uri: String, mime_type: String, name: String) -> Self {
        if mime_type.starts_with("image/") {
            Self::ImageUrl {
                image_url: UploadedImageResponse { url: uri },
            }
        } else {
            Self::File {
                file: UploadedFileResponse {
                    url: uri,
                    mime_type,
                    name,
                },
            }
        }
    }
}

impl From<meridian_core::provider::ToolCall> for ToolCallInfoResponse {
    fn from(call: meridian_core::provider::ToolCall) -> Self {
        Self {
            id: call.id,
            kind: ToolCallKind::Function,
            function: ToolCallFunctionResponse {
                name: call.name,
                arguments: call.arguments,
            },
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MessageSource {
    Voice,
    Shell,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MessageContextKind {
    ProjectFile,
    ProjectDirectory,
    ShellOutput,
    Conversation,
}

impl From<CoreMessageContextKind> for MessageContextKind {
    fn from(kind: CoreMessageContextKind) -> Self {
        match kind {
            CoreMessageContextKind::ProjectFile => Self::ProjectFile,
            CoreMessageContextKind::ProjectDirectory => Self::ProjectDirectory,
            CoreMessageContextKind::ShellOutput => Self::ShellOutput,
            CoreMessageContextKind::Conversation => Self::Conversation,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(try_from = "i32", into = "i32")]
pub enum MessageRating {
    Negative,
    Positive,
}

impl TryFrom<i32> for MessageRating {
    type Error = String;

    fn try_from(value: i32) -> Result<Self, Self::Error> {
        match value {
            -1 => Ok(Self::Negative),
            1 => Ok(Self::Positive),
            _ => Err(format!("unknown message rating {value}; expected -1 or 1")),
        }
    }
}

impl From<MessageRating> for i32 {
    fn from(rating: MessageRating) -> Self {
        match rating {
            MessageRating::Negative => -1,
            MessageRating::Positive => 1,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ToolOutcome {
    Success,
    Denied,
    Error,
}

impl From<CoreToolOutcome> for ToolOutcome {
    fn from(outcome: CoreToolOutcome) -> Self {
        match outcome {
            CoreToolOutcome::Success => Self::Success,
            CoreToolOutcome::Denied => Self::Denied,
            CoreToolOutcome::Error => Self::Error,
        }
    }
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct MessageContextInfoResponse {
    pub id: String,
    pub position: i32,
    pub kind: MessageContextKind,
    pub display_path: Option<String>,
    pub line_start: Option<i32>,
    pub line_end: Option<i32>,
    pub byte_count: i32,
    pub line_count: i32,
    pub token_count: i32,
    pub truncated: bool,
}

impl TryFrom<db::entity::message_context_item::Model> for MessageContextInfoResponse {
    type Error = String;

    fn try_from(row: db::entity::message_context_item::Model) -> Result<Self, Self::Error> {
        if row.id.is_empty() {
            return Err("message context item id must not be empty".to_string());
        }
        if row.position < 0 || row.byte_count < 0 || row.line_count < 0 || row.token_count < 0 {
            return Err(format!("message context item {} has negative counts", row.id));
        }
        if row.line_start.is_some_and(|value| value <= 0)
            || row.line_end.is_some_and(|value| value <= 0)
            || matches!((row.line_start, row.line_end), (Some(start), Some(end)) if end < start)
        {
            return Err(format!("message context item {} has an invalid line range", row.id));
        }
        // Both typed at the read: a flag outside 0/1 or an unknown kind failed
        // it there.
        let truncated = row.truncated.get();
        let core_kind = row.kind;
        match core_kind {
            CoreMessageContextKind::ProjectFile => {
                if row.display_path.as_deref().is_none_or(str::is_empty) {
                    return Err(format!("project file context item {} has no display_path", row.id));
                }
                if row.line_start.is_some() != row.line_end.is_some() {
                    return Err(format!("project file context item {} has a partial line range", row.id));
                }
            }
            CoreMessageContextKind::ProjectDirectory => {
                if row.display_path.as_deref().is_none_or(str::is_empty) {
                    return Err(format!("project directory context item {} has no display_path", row.id));
                }
                if row.line_start.is_some() || row.line_end.is_some() {
                    return Err(format!("project directory context item {} has a line range", row.id));
                }
            }
            CoreMessageContextKind::ShellOutput => {
                if row.display_path.is_some() || row.line_start.is_some() || row.line_end.is_some() {
                    return Err(format!("shell output context item {} has file metadata", row.id));
                }
            }
            CoreMessageContextKind::Conversation => {
                // `display_path` carries the referenced conversation's title —
                // the hosted prompt path and the transcript chip both read it.
                if row.display_path.as_deref().is_none_or(str::is_empty) {
                    return Err(format!("conversation context item {} has no title", row.id));
                }
                if row.line_start.is_some() || row.line_end.is_some() {
                    return Err(format!("conversation context item {} has a line range", row.id));
                }
            }
        }
        Ok(Self {
            id: row.id,
            position: row.position,
            kind: core_kind.into(),
            display_path: row.display_path,
            line_start: row.line_start,
            line_end: row.line_end,
            byte_count: row.byte_count,
            line_count: row.line_count,
            token_count: row.token_count,
            truncated,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AutoReviewOutcome {
    Allow,
    Deny,
    Unreadable,
}

impl From<CoreAutoReviewOutcome> for AutoReviewOutcome {
    fn from(outcome: CoreAutoReviewOutcome) -> Self {
        match outcome {
            CoreAutoReviewOutcome::Allow => Self::Allow,
            CoreAutoReviewOutcome::Deny => Self::Deny,
            CoreAutoReviewOutcome::Unreadable => Self::Unreadable,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AutoReviewRisk {
    Low,
    Medium,
    High,
    Critical,
}

impl From<CoreAutoReviewRisk> for AutoReviewRisk {
    fn from(risk: CoreAutoReviewRisk) -> Self {
        match risk {
            CoreAutoReviewRisk::Low => Self::Low,
            CoreAutoReviewRisk::Medium => Self::Medium,
            CoreAutoReviewRisk::High => Self::High,
            CoreAutoReviewRisk::Critical => Self::Critical,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AutoReviewAuthorization {
    Unknown,
    Low,
    Medium,
    High,
}

impl From<CoreAutoReviewAuthorization> for AutoReviewAuthorization {
    fn from(authorization: CoreAutoReviewAuthorization) -> Self {
        match authorization {
            CoreAutoReviewAuthorization::Unknown => Self::Unknown,
            CoreAutoReviewAuthorization::Low => Self::Low,
            CoreAutoReviewAuthorization::Medium => Self::Medium,
            CoreAutoReviewAuthorization::High => Self::High,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AutoReviewStage {
    Quick,
    Investigate,
}

impl From<CoreAutoReviewStage> for AutoReviewStage {
    fn from(stage: CoreAutoReviewStage) -> Self {
        match stage {
            CoreAutoReviewStage::Quick => Self::Quick,
            CoreAutoReviewStage::Investigate => Self::Investigate,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct AutoReviewEvidenceInfoResponse {
    pub tool: String,
    pub arguments: String,
}

impl From<CoreAutoReviewEvidence> for AutoReviewEvidenceInfoResponse {
    fn from(evidence: CoreAutoReviewEvidence) -> Self {
        Self {
            tool: evidence.tool,
            arguments: evidence.arguments,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct AutoReviewVerdictInfoResponse {
    pub outcome: AutoReviewOutcome,
    pub risk: Option<AutoReviewRisk>,
    pub authorization: Option<AutoReviewAuthorization>,
    pub rationale: Option<String>,
    pub stage: Option<AutoReviewStage>,
    pub model: Option<String>,
    pub evidence: Vec<AutoReviewEvidenceInfoResponse>,
}

impl From<CoreAutoReviewVerdict> for AutoReviewVerdictInfoResponse {
    fn from(verdict: CoreAutoReviewVerdict) -> Self {
        Self {
            outcome: verdict.outcome.into(),
            risk: verdict.risk.map(Into::into),
            authorization: verdict.authorization.map(Into::into),
            rationale: verdict.rationale,
            stage: verdict.stage.map(Into::into),
            model: verdict.model,
            evidence: verdict.evidence.into_iter().map(Into::into).collect(),
        }
    }
}

/// The public transcript shape. Database rows are not serializable: adding an
/// internal column must require an explicit decision here before it can cross
/// the Tauri boundary.
#[derive(Debug, Clone, serde::Serialize)]
pub struct MessageInfoResponse {
    pub id: String,
    pub conversation_id: String,
    pub role: MessageRole,
    pub content: String,
    pub provider_id: Option<String>,
    pub model_id: Option<String>,
    pub input_tokens: Option<i32>,
    pub output_tokens: Option<i32>,
    pub tool_calls: Option<Vec<ToolCallInfoResponse>>,
    pub tool_call_id: Option<String>,
    pub sort_order: i32,
    pub created_at: i64,
    pub reasoning_content: Option<String>,
    pub rating: Option<MessageRating>,
    pub is_compact_summary: bool,
    pub sender_id: Option<i64>,
    pub parent_id: Option<String>,
    pub compact_anchor_id: Option<String>,
    pub source: Option<MessageSource>,
    pub turn_id: Option<String>,
    pub tool_outcome: Option<ToolOutcome>,
    pub cache_read_tokens: Option<i32>,
    pub cache_write_tokens: Option<i32>,
    pub provider_name: Option<String>,
    /// Automatic-review verdicts for this row's tool calls, keyed by call id.
    /// Crosses the boundary because the card that shows a denied call has to be
    /// able to say who denied it and why — a reload that lost the reason would
    /// leave the model's refusal looking like its own choice.
    pub auto_review: Option<std::collections::BTreeMap<String, AutoReviewVerdictInfoResponse>>,
    /// What a hosted agent said each Edit/Write on this row changed, keyed by
    /// call id. `None` for every row the agent reported nothing for. Crosses
    /// the boundary so a reloaded card draws the diff the agent computed —
    /// with the file's pre-overwrite text — rather than one reconstructed from
    /// the arguments.
    pub tool_diffs: Option<std::collections::BTreeMap<String, Vec<ToolCallDiffInfoResponse>>>,
    /// Descriptors only. Raw file snapshots and command output stay behind the
    /// provider/preview boundary.
    pub context_items: Vec<MessageContextInfoResponse>,
    /// Pictures and other files a tool returned beside `content`, on a tool
    /// row; empty everywhere else. `content` is then only the text — the
    /// stored envelope never crosses the boundary as a string.
    pub tool_media: Vec<meridian_core::agent::tool_media::ToolMediaResponse>,
    /// Milliseconds from the request going out to the first model token on this
    /// row. Null until a native stream records it.
    pub ttft_ms: Option<i64>,
    /// Milliseconds from that first token to the stream ending.
    pub generation_ms: Option<i64>,
}

/// One hunk of the diff a hosted agent reported. `old_text` is null for a file
/// that did not exist; `line` is the hunk's first line after the edit, null
/// when the adapter did not say.
#[derive(Debug, Clone, serde::Serialize)]
pub struct ToolCallDiffInfoResponse {
    pub path: String,
    pub old_text: Option<String>,
    pub new_text: String,
    pub line: Option<u32>,
}

impl From<meridian_core::events::ToolCallDiff> for ToolCallDiffInfoResponse {
    fn from(diff: meridian_core::events::ToolCallDiff) -> Self {
        Self {
            path: diff.path,
            old_text: diff.old_text,
            new_text: diff.new_text,
            line: diff.line,
        }
    }
}

impl TryFrom<message_entity::Model> for MessageInfoResponse {
    type Error = String;

    fn try_from(row: message_entity::Model) -> Result<Self, Self::Error> {
        let role = db::models::message::MessageRole::parse(&row.role)?;
        match (role, row.tool_call_id.as_deref()) {
            (db::models::message::MessageRole::Tool, Some(call_id)) if !call_id.is_empty() => {}
            (db::models::message::MessageRole::Tool, _) => {
                return Err(format!("tool message {} is missing tool_call_id", row.id));
            }
            (_, Some(_)) => return Err(format!("non-tool message {} has a tool_call_id", row.id)),
            (_, None) => {}
        }
        for (field, value) in [
            ("input_tokens", row.input_tokens),
            ("output_tokens", row.output_tokens),
            ("cache_read_tokens", row.cache_read_tokens),
            ("cache_write_tokens", row.cache_write_tokens),
        ] {
            if value.is_some_and(|value| value < 0) {
                return Err(format!("message {} has negative {field}", row.id));
            }
        }
        for (field, value) in [("ttft_ms", row.ttft_ms), ("generation_ms", row.generation_ms)] {
            if value.is_some_and(|value| value < 0) {
                return Err(format!("message {} has negative {field}", row.id));
            }
        }
        if !matches!(row.rating, None | Some(-1 | 1)) {
            return Err(format!("message {} has invalid rating", row.id));
        }
        if row.rating.is_some() && role != db::models::message::MessageRole::Assistant {
            return Err(format!("non-assistant message {} has a rating", row.id));
        }
        // Held to 0/1 at the read, by whichever ORM made it.
        let is_compact_summary = row.is_compact_summary.get();
        let stored_tool_calls = match role {
            db::models::message::MessageRole::Assistant => {
                parse_stored_tool_calls(row.schema_version, row.tool_calls.as_deref())
                    .map_err(|error| format!("message {} has invalid persisted tool_calls: {error}", row.id))?
            }
            _ if row.tool_calls.is_some() => {
                return Err(format!("non-assistant message {} has persisted tool_calls", row.id));
            }
            _ => Vec::new(),
        };
        let auto_review = row
            .auto_review
            .as_deref()
            .map(|raw| {
                serde_json::from_str::<std::collections::BTreeMap<String, CoreAutoReviewVerdict>>(raw)
                    .map(|verdicts| {
                        verdicts
                            .into_iter()
                            .map(|(call_id, verdict)| (call_id, verdict.into()))
                            .collect::<std::collections::BTreeMap<_, _>>()
                    })
                    .map_err(|error| format!("message {} has invalid persisted auto_review: {error}", row.id))
            })
            .transpose()?;
        if auto_review.is_some() && role != db::models::message::MessageRole::Assistant {
            return Err(format!("non-assistant message {} has auto_review metadata", row.id));
        }
        let auto_review = auto_review.map(|mut verdicts| {
            let call_ids = stored_tool_calls
                .iter()
                .map(|call| call.id.as_str())
                .collect::<std::collections::BTreeSet<_>>();
            verdicts.retain(|call_id, _| !call_id.is_empty() && call_ids.contains(call_id.as_str()));
            verdicts
        });
        // Same policy as `auto_review`: decoded strictly through the core's
        // typed shape, refused on a row that made no calls, and an entry for
        // a call this row does not have is dropped rather than drawn under
        // nothing.
        let tool_diffs = row
            .tool_diffs
            .as_deref()
            .map(|raw| {
                serde_json::from_str::<std::collections::BTreeMap<String, Vec<meridian_core::events::ToolCallDiff>>>(
                    raw,
                )
                .map_err(|error| format!("message {} has invalid persisted tool_diffs: {error}", row.id))
            })
            .transpose()?;
        if tool_diffs.is_some() && role != db::models::message::MessageRole::Assistant {
            return Err(format!("non-assistant message {} has tool_diffs", row.id));
        }
        let tool_diffs = tool_diffs.map(|diffs| {
            let call_ids = stored_tool_calls
                .iter()
                .map(|call| call.id.as_str())
                .collect::<std::collections::BTreeSet<_>>();
            diffs
                .into_iter()
                .filter(|(call_id, _)| !call_id.is_empty() && call_ids.contains(call_id.as_str()))
                .map(|(call_id, hunks)| (call_id, hunks.into_iter().map(Into::into).collect::<Vec<_>>()))
                .collect::<std::collections::BTreeMap<_, _>>()
        });
        let tool_calls = row
            .tool_calls
            .is_some()
            .then(|| stored_tool_calls.into_iter().map(Into::into).collect());
        let tool_outcome = row
            .tool_outcome
            .as_deref()
            .map(CoreToolOutcome::parse)
            .transpose()?
            .map(Into::into);
        if tool_outcome.is_some() && role != db::models::message::MessageRole::Tool {
            return Err(format!("non-tool message {} has a tool_outcome", row.id));
        }
        let source = match (role, row.source.as_deref()) {
            (_, None) | (db::models::message::MessageRole::Context, Some(_)) => None,
            (db::models::message::MessageRole::User, Some("voice")) => Some(MessageSource::Voice),
            (db::models::message::MessageRole::User, Some("shell")) => Some(MessageSource::Shell),
            (_, Some(source)) => return Err(format!("message {} has invalid public source {source:?}", row.id)),
        };
        // Context rows carry frozen memory and other injected background. The
        // transcript needs their ids to preserve the branch shape, not their
        // private prompt body.
        let (content, tool_media) = match role {
            db::models::message::MessageRole::Context => (String::new(), Vec::new()),
            db::models::message::MessageRole::Tool => {
                let view = meridian_core::agent::tool_media::view(&row.content, row.schema_version)
                    .map_err(|error| format!("tool message {}: {error}", row.id))?;
                (view.text, view.media)
            }
            _ => (row.content, Vec::new()),
        };
        Ok(Self {
            id: row.id,
            conversation_id: row.conversation_id,
            role: role.into(),
            content,
            provider_id: row.provider_id,
            model_id: row.model_id,
            input_tokens: row.input_tokens,
            output_tokens: row.output_tokens,
            tool_calls,
            tool_call_id: row.tool_call_id,
            sort_order: row.sort_order,
            created_at: row.created_at,
            reasoning_content: row.reasoning_content,
            rating: row.rating.map(MessageRating::try_from).transpose()?,
            is_compact_summary,
            sender_id: row.sender_id,
            parent_id: row.parent_id,
            compact_anchor_id: row.compact_anchor_id,
            source,
            turn_id: row.turn_id,
            tool_outcome,
            cache_read_tokens: row.cache_read_tokens,
            cache_write_tokens: row.cache_write_tokens,
            provider_name: row.provider_name,
            auto_review,
            tool_diffs,
            context_items: Vec::new(),
            tool_media,
            ttft_ms: row.ttft_ms,
            generation_ms: row.generation_ms,
        })
    }
}

impl MessageInfoResponse {
    fn with_context_items(mut self, items: Vec<db::entity::message_context_item::Model>) -> Result<Self, String> {
        if !items.is_empty() && self.role != MessageRole::User {
            return Err(format!("non-user message {} has context items", self.id));
        }
        self.context_items = items
            .into_iter()
            .enumerate()
            .map(|(position, item)| {
                if item.message_id != self.id {
                    return Err(format!(
                        "message context item {} belongs to {}, not {}",
                        item.id, item.message_id, self.id
                    ));
                }
                if item.position != position as i32 {
                    return Err(format!(
                        "message context item {} has non-contiguous position {}",
                        item.id, item.position
                    ));
                }
                item.try_into()
            })
            .collect::<Result<_, _>>()?;
        Ok(self)
    }
}

/// The active path, the summary that applies to it, and where it can be paged.
///
/// Returned as one snapshot so the caller never renders a half-applied state:
/// fetching the messages and the branch points separately would leave a frame
/// where the pagers describe a path that is no longer on screen.
pub type MessageListResponse = Vec<MessageInfoResponse>;
pub type BranchPointListResponse = Vec<BranchPointInfoResponse>;

#[derive(serde::Serialize)]
pub struct MessageTreeResponse {
    /// The summary, when one applies, is appended rather than placed in order —
    /// the front end picks it out by `is_compact_summary` and draws it as a
    /// boundary marker, not as part of the transcript.
    pub messages: MessageListResponse,
    pub head_message_id: Option<String>,
    pub branches: BranchPointListResponse,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct BranchPointInfoResponse {
    pub message_id: String,
    pub index: usize,
    pub total: usize,
    pub sibling_ids: Vec<String>,
}

impl From<db::sea::ops::message::BranchPoint> for BranchPointInfoResponse {
    fn from(point: db::sea::ops::message::BranchPoint) -> Self {
        Self {
            message_id: point.message_id,
            index: point.index,
            total: point.total,
            sibling_ids: point.sibling_ids,
        }
    }
}

#[derive(serde::Serialize)]
pub struct MessageContextContentResponse {
    pub descriptor: MessageContextInfoResponse,
    pub content: String,
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MessageContextReadRequest {
    pub conversation_id: String,
    pub item_id: String,
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ConversationSnapshotRequest {
    pub conversation_id: String,
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MessageBranchSwitchRequest {
    pub conversation_id: String,
    pub message_id: String,
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MessageDeleteRequest {
    pub conversation_id: String,
    pub id: String,
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MessageRatingUpdateRequest {
    pub id: String,
    #[serde(deserialize_with = "meridian_core::events::deserialize_required_nullable")]
    pub rating: Option<MessageRating>,
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ConversationExportRequest {
    pub conversation_id: String,
    pub format: ConversationExportFormat,
    #[serde(deserialize_with = "meridian_core::events::deserialize_required_nullable")]
    pub output_path: Option<String>,
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MessageMediaExportRequest {
    pub conversation_id: String,
    /// A `file://` URI from a tool row's media of this conversation.
    pub uri: String,
    pub output_path: String,
}

/// Copy a file a tool returned out of the conversation's attachment directory
/// to where the user chose. The source is held to that directory exactly like
/// a tool row is: a URI naming anything else is refused, not copied.
#[tauri::command]
pub async fn export_message_media(app: tauri::AppHandle, request: MessageMediaExportRequest) -> Result<(), String> {
    let MessageMediaExportRequest {
        conversation_id,
        uri,
        output_path,
    } = request;
    let files_root = meridian_core::files::files_dir(&app.services().paths.data_dir);
    let source = meridian_core::files::resolve_conversation_file(&uri, &files_root, &conversation_id)
        .ok_or("the file is not one of this conversation's attachments")?;
    tokio::fs::copy(&source, &output_path)
        .await
        .map(|_| ())
        .map_err(|e| format!("could not save the file: {e}"))
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct ConversationExportResponse {
    pub path: String,
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum MessageFileUploadSource {
    Path {
        file_path: String,
    },
    Bytes {
        file_name: String,
        /// The file's bytes, base64-encoded — Android has no raw IPC, and one
        /// encoding shared by every platform beats a fast path only some have.
        data_base64: String,
    },
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MessageFileUploadRequest {
    pub conversation_id: String,
    pub source: MessageFileUploadSource,
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LocalImagePreviewRequest {
    pub file_path: String,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct LocalImagePreviewResponse {
    pub mime_type: String,
    pub data_base64: String,
}

/// Read raw context only while its owning message is on this conversation's
/// active branch. Knowing an item UUID is not authority to read a sibling's
/// repository snapshot or command output.
#[tauri::command]
pub async fn read_message_context_item(
    app: tauri::AppHandle,
    request: MessageContextReadRequest,
) -> Result<MessageContextContentResponse, String> {
    let MessageContextReadRequest {
        conversation_id,
        item_id,
    } = request;
    // One snapshot: the item has to be on the path the head names at the
    // moment it is read.
    app.services()
        .db
        .read(async |tx| {
            const OFF_BRANCH: &str = "context item is not on the active conversation branch";
            let conv = conversation_ops::get(tx, &conversation_id)
                .await?
                .ok_or_else(|| ReadError::Contract(OFF_BRANCH.into()))?;
            let history = message_ops::list(tx, &conversation_id).await?;
            let active = message_ops::active_context(&history, conv.head_message_id.as_deref());
            let active_ids = active.path.into_iter().map(|row| row.id).collect::<Vec<_>>();
            let item = db::sea::ops::message_context_item::list_for_messages(tx, &active_ids)
                .await?
                .into_values()
                .flatten()
                .find(|item| item.id == item_id)
                .ok_or_else(|| ReadError::Contract(OFF_BRANCH.into()))?;
            let descriptor = MessageContextInfoResponse::try_from(item.clone())?;
            Ok::<_, ReadError>(MessageContextContentResponse {
                descriptor,
                content: item.content,
            })
        })
        .await
        .map_err(String::from)
}

/// What a snapshot read fails on: the database, or a stored value that breaks
/// its contract. Kept apart so a person reads the contract's own words rather
/// than a wrapped database error.
#[derive(Debug)]
enum ReadError {
    Db(DbErr),
    Contract(String),
}

impl From<DbErr> for ReadError {
    fn from(error: DbErr) -> Self {
        Self::Db(error)
    }
}

impl From<String> for ReadError {
    fn from(message: String) -> Self {
        Self::Contract(message)
    }
}

impl From<ReadError> for String {
    fn from(error: ReadError) -> Self {
        match error {
            ReadError::Db(error) => error.to_string(),
            ReadError::Contract(message) => message,
        }
    }
}

async fn read_tree_with_conversation(
    db: &impl Snapshot,
    conversation_id: &str,
) -> Result<(db::entity::conversation::Model, MessageTreeResponse), ReadError> {
    let conv = conversation_ops::get(db, conversation_id)
        .await?
        .ok_or_else(|| ReadError::Contract(format!("conversation {conversation_id} not found")))?;
    let history = message_ops::list(db, conversation_id).await?;
    let ctx = message_ops::active_context(&history, conv.head_message_id.as_deref());
    let branches = message_ops::branch_points(&history, &ctx.path)
        .into_iter()
        .map(Into::into)
        .collect();
    let head_message_id = ctx.head_id.clone();
    let ids = ctx.path.iter().map(|row| row.id.clone()).collect::<Vec<_>>();
    let mut context_items = db::sea::ops::message_context_item::list_for_messages(db, &ids).await?;
    let mut messages = ctx
        .path
        .into_iter()
        .map(|row| {
            let items = context_items.remove(&row.id).unwrap_or_default();
            MessageInfoResponse::try_from(row).and_then(|message| message.with_context_items(items))
        })
        .collect::<Result<Vec<_>, _>>()?;
    if let Some(summary) = ctx.summary {
        messages.push(summary.try_into()?);
    }
    Ok((
        conv,
        MessageTreeResponse {
            messages,
            head_message_id,
            branches,
        },
    ))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TurnStatus {
    Running,
    WaitingReview,
    Done,
    Cancelled,
    Failed,
    Interrupted,
}

impl From<CoreTurnStatus> for TurnStatus {
    fn from(status: CoreTurnStatus) -> Self {
        match status {
            CoreTurnStatus::Running => Self::Running,
            CoreTurnStatus::WaitingReview => Self::WaitingReview,
            CoreTurnStatus::Done => Self::Done,
            CoreTurnStatus::Cancelled => Self::Cancelled,
            CoreTurnStatus::Failed => Self::Failed,
            CoreTurnStatus::Interrupted => Self::Interrupted,
        }
    }
}

/// The group a hosted session's incident belongs to. The shell's own spelling
/// of `meridian_core::events::AcpNoticeCategory`, so a change there is a
/// contract change here rather than a silent widening.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AcpNoticeCategory {
    Connection,
    Access,
    Limit,
    Request,
    Service,
    Unknown,
}

impl From<meridian_core::events::AcpNoticeCategory> for AcpNoticeCategory {
    fn from(category: meridian_core::events::AcpNoticeCategory) -> Self {
        use meridian_core::events::AcpNoticeCategory as Core;
        match category {
            Core::Connection => Self::Connection,
            Core::Access => Self::Access,
            Core::Limit => Self::Limit,
            Core::Request => Self::Request,
            Core::Service => Self::Service,
            Core::Unknown => Self::Unknown,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AcpNoticeSeverity {
    Warning,
    Error,
}

impl From<meridian_core::events::AcpNoticeSeverity> for AcpNoticeSeverity {
    fn from(severity: meridian_core::events::AcpNoticeSeverity) -> Self {
        use meridian_core::events::AcpNoticeSeverity as Core;
        match severity {
            Core::Warning => Self::Warning,
            Core::Error => Self::Error,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AcpNoticeAction {
    Retry,
    Login,
    NewSession,
}

impl From<meridian_core::events::AcpNoticeAction> for AcpNoticeAction {
    fn from(action: meridian_core::events::AcpNoticeAction) -> Self {
        use meridian_core::events::AcpNoticeAction as Core;
        match action {
            Core::Retry => Self::Retry,
            Core::Login => Self::Login,
            Core::NewSession => Self::NewSession,
        }
    }
}

/// One incident a hosted Claude Code session reported, at its latest revision.
///
/// `turn_id` is null for a session-scoped incident. The nullable keys are
/// always serialised, so a client can tell the current contract from an
/// incomplete payload.
#[derive(serde::Serialize)]
pub struct AcpSessionNoticeInfoResponse {
    pub id: String,
    pub conversation_id: String,
    pub turn_id: Option<String>,
    pub notice_id: String,
    pub revision: u32,
    pub category: AcpNoticeCategory,
    pub severity: AcpNoticeSeverity,
    pub title: String,
    pub details: Option<String>,
    pub reason: Option<String>,
    pub actions: Vec<AcpNoticeAction>,
    pub created_at: i64,
    pub updated_at: i64,
}

impl TryFrom<db::entity::acp_session_notice::Model> for AcpSessionNoticeInfoResponse {
    type Error = String;

    /// Through the core's own projection, which is where the stored action
    /// list is decoded strictly. A row that cannot be read is an error: an
    /// incident with its recommendations silently dropped would be drawn as
    /// one that recommends nothing.
    fn try_from(row: db::entity::acp_session_notice::Model) -> Result<Self, String> {
        let event = meridian_core::events::AcpSessionNoticeEvent::try_from(row)?;
        Ok(Self {
            id: event.id,
            conversation_id: event.conversation_id,
            turn_id: event.turn_id,
            notice_id: event.notice_id,
            revision: event.revision,
            category: event.category.into(),
            severity: event.severity.into(),
            title: event.title,
            details: event.details,
            reason: event.reason,
            actions: event.actions.into_iter().map(Into::into).collect(),
            created_at: event.created_at,
            updated_at: event.updated_at,
        })
    }
}

pub type AcpSessionNoticeListResponse = Vec<AcpSessionNoticeInfoResponse>;

#[cfg(test)]
impl TurnStatus {
    fn as_str(self) -> &'static str {
        match self {
            Self::Running => "running",
            Self::WaitingReview => "waiting_review",
            Self::Done => "done",
            Self::Cancelled => "cancelled",
            Self::Failed => "failed",
            Self::Interrupted => "interrupted",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TurnPhase {
    Streaming,
    AwaitingApproval,
    RunningTool,
    Compacting,
}

impl From<CoreTurnPhase> for TurnPhase {
    fn from(phase: CoreTurnPhase) -> Self {
        match phase {
            CoreTurnPhase::Streaming => Self::Streaming,
            CoreTurnPhase::AwaitingApproval => Self::AwaitingApproval,
            CoreTurnPhase::RunningTool => Self::RunningTool,
            CoreTurnPhase::Compacting => Self::Compacting,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TurnPricingStatus {
    Exact,
    Estimated,
    LowerBound,
    Subscription,
    External,
    Unavailable,
}

impl From<db::sea::ops::usage::TurnPricingStatus> for TurnPricingStatus {
    fn from(status: db::sea::ops::usage::TurnPricingStatus) -> Self {
        match status {
            db::sea::ops::usage::TurnPricingStatus::Exact => Self::Exact,
            db::sea::ops::usage::TurnPricingStatus::Estimated => Self::Estimated,
            db::sea::ops::usage::TurnPricingStatus::LowerBound => Self::LowerBound,
            db::sea::ops::usage::TurnPricingStatus::Subscription => Self::Subscription,
            db::sea::ops::usage::TurnPricingStatus::External => Self::External,
            db::sea::ops::usage::TurnPricingStatus::Unavailable => Self::Unavailable,
        }
    }
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct TurnUsageInfoResponse {
    pub messages: i64,
    pub missing_token_usage_messages: i64,
    pub incomplete_token_usage_messages: i64,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub cache_read_tokens: i64,
    pub cache_write_tokens: i64,
    pub server_tool_calls: i64,
    pub input_cost: Option<meridian_core::decimal::Decimal>,
    pub output_cost: Option<meridian_core::decimal::Decimal>,
    pub cache_cost: Option<meridian_core::decimal::Decimal>,
    pub tool_cost: Option<meridian_core::decimal::Decimal>,
    pub total_cost: Option<meridian_core::decimal::Decimal>,
    pub unpriced_token_messages: i64,
    pub unpriced_input_messages: i64,
    pub unpriced_output_messages: i64,
    pub unpriced_cache_messages: i64,
    pub unpriced_tool_messages: i64,
    pub estimated_token_messages: i64,
    pub estimated_tool_messages: i64,
    pub estimated_messages: i64,
    pub unpriced_messages: i64,
    pub metered_messages: i64,
    pub subscription_messages: i64,
    pub external_messages: i64,
    pub pricing_status: TurnPricingStatus,
}

impl From<db::sea::ops::usage::TurnUsageSummary> for TurnUsageInfoResponse {
    fn from(usage: db::sea::ops::usage::TurnUsageSummary) -> Self {
        Self {
            messages: usage.messages,
            missing_token_usage_messages: usage.missing_token_usage_messages,
            incomplete_token_usage_messages: usage.incomplete_token_usage_messages,
            input_tokens: usage.input_tokens,
            output_tokens: usage.output_tokens,
            cache_read_tokens: usage.cache_read_tokens,
            cache_write_tokens: usage.cache_write_tokens,
            server_tool_calls: usage.server_tool_calls,
            input_cost: usage.input_cost,
            output_cost: usage.output_cost,
            cache_cost: usage.cache_cost,
            tool_cost: usage.tool_cost,
            total_cost: usage.total_cost,
            unpriced_token_messages: usage.unpriced_token_messages,
            unpriced_input_messages: usage.unpriced_input_messages,
            unpriced_output_messages: usage.unpriced_output_messages,
            unpriced_cache_messages: usage.unpriced_cache_messages,
            unpriced_tool_messages: usage.unpriced_tool_messages,
            estimated_token_messages: usage.estimated_token_messages,
            estimated_tool_messages: usage.estimated_tool_messages,
            estimated_messages: usage.estimated_messages,
            unpriced_messages: usage.unpriced_messages,
            metered_messages: usage.metered_messages,
            subscription_messages: usage.subscription_messages,
            external_messages: usage.external_messages,
            pricing_status: usage.pricing_status.into(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SubAgentKind {
    Explore,
    Agent,
}

impl From<CoreSubAgentKind> for SubAgentKind {
    fn from(kind: CoreSubAgentKind) -> Self {
        match kind {
            CoreSubAgentKind::Explore => Self::Explore,
            CoreSubAgentKind::Agent => Self::Agent,
        }
    }
}

/// A turn as the transcript needs it: how it ended, and what it was doing.
///
/// `status` is not the stored column. A turn that stopped without recording an
/// ending leaves `running` behind, and reconciliation only rewrites those at
/// startup, so the row alone would have a turn that ended an hour ago read as
/// one still in progress. The coordinator decides, and the answer arrives
/// already decided — the front end has no way to ask.
///
/// What it does not say is why. The rule is "no recorded ending, and not being
/// run", which the application being killed satisfies and so does a task that
/// panicked while it carried on.
#[derive(serde::Serialize)]
pub struct TurnInfoResponse {
    pub id: String,
    pub status: TurnStatus,
    pub phase: Option<TurnPhase>,
    pub phase_tool: Option<String>,
    pub error: Option<String>,
    pub started_at: i64,
    pub ended_at: Option<i64>,
    /// Durable, audit-backed cost for this turn. `None` means no billed audit
    /// row carried this turn id; pricing status inside distinguishes an exact
    /// local zero from subscription/external/unavailable cost.
    pub usage: Option<TurnUsageInfoResponse>,
    /// What set the turn going. A turn nobody asked for has no question above
    /// it, and the transcript starts a group of its own for it.
    pub trigger: meridian_core::turn::TurnTrigger,
}

/// A delegated run as the card on the parent's turn needs it.
///
/// `status` is judged the same way `TurnInfoResponse`'s is, against the coordinator —
/// but against the *sub-agent's* conversation, not the parent's. The parent's
/// revision does not move when a child's lease is taken or released, so reusing
/// the parent's reading here would leave a sub-agent that died in a panic
/// spinning on the card for ever.
#[derive(serde::Serialize)]
pub struct SubAgentRunInfoResponse {
    pub conversation_id: String,
    pub spawned_by_message_id: Option<String>,
    pub spawned_by_call_id: Option<String>,
    pub spawned_turn_id: Option<String>,
    pub agent_kind: SubAgentKind,
    pub title: Option<String>,
    pub steps: i64,
    /// `None` when the delegating turn's row has gone. The card reads that as
    /// "no longer running" rather than inventing an ending.
    pub status: Option<TurnStatus>,
}

fn parse_sub_agent_kind(value: Option<&str>, conversation_id: &str) -> Result<SubAgentKind, String> {
    let value = value.ok_or_else(|| format!("delegated conversation {conversation_id} is missing agent_kind"))?;
    CoreSubAgentKind::parse(value)
        .map(Into::into)
        .map_err(|error| format!("delegated conversation {conversation_id}: {error}"))
}

/// Everything one conversation needs to be drawn, as of one moment.
pub type TurnListResponse = Vec<TurnInfoResponse>;
pub type SubAgentRunListResponse = Vec<SubAgentRunInfoResponse>;

#[derive(serde::Serialize)]
pub struct ConversationSnapshotResponse {
    pub conversation: ConversationInfoResponse,
    pub tree: MessageTreeResponse,
    pub turns: TurnListResponse,
    pub pending_approvals: crate::commands::approval::PendingApprovalListResponse,
    pub plan_reviews: crate::commands::plan_review::PlanReviewSummaryListResponse,
    /// Empty for every conversation that has never delegated.
    pub sub_agent_runs: SubAgentRunListResponse,
    /// What a hosted Claude Code session reported about itself — failures and
    /// warnings, at their latest revision. Empty for a native conversation.
    pub acp_notices: AcpSessionNoticeListResponse,
}

/// One conversation, read as one state rather than assembled from several.
///
/// Replaces three parallel commands. Those could interleave with a running
/// turn — the tree read before a tool result landed, the turns read after —
/// and the front end would draw a conversation that was never true at any
/// instant, with a turn recorded as finished above a transcript that stops
/// mid-tool.
///
/// Three reads, and neither ordering of the first two is safe on its own:
///
/// 1. **The coordinator, then the database, then the coordinator again.**
///    Reading the register first and trusting it lets a turn start in the gap:
///    the register says nobody is running, the transaction then reads that
///    turn's fresh `running` row, and a live turn is reported as one that
///    crashed. Reading it afterwards has the mirror fault — a turn that
///    finished cleanly in the gap leaves its row read as `running` and its
///    lease already gone. So the register is read on both sides and the pass is
///    only believed if it did not move; `Observed` carries a revision because
///    comparing the held id would miss "nobody, then a short turn, then nobody
///    again", which is the sequence that produces exactly this.
/// 2. **The database, in one transaction.** WAL gives a deferred transaction a
///    consistent view from its first read, so the head, the messages and the
///    turns all describe the same instant. Without it a row written between two
///    of the queries produces a state that never existed.
/// 3. **The approval registry, last.** It is memory, not rows, so it cannot
///    join the transaction — but read after the tree, every approval belonging
///    to a row that was read is visible. Read first, one registered in between
///    would be missing while its row was present, and a live card would draw as
///    orphaned. The other way round, an approval for a row not in the tree
///    matches nothing and is dropped, which costs nothing.
#[tauri::command]
pub async fn get_conversation_snapshot(
    app: tauri::AppHandle,
    request: ConversationSnapshotRequest,
) -> Result<ConversationSnapshotResponse, String> {
    let ConversationSnapshotRequest { conversation_id } = request;
    let services = app.services();
    let coordinator = services.turns.clone();
    let db = &services.db;

    let mut settled = None;
    for attempt in 0..SNAPSHOT_ATTEMPTS {
        // The children have to be named before the coordinator is read, because
        // each of them is a separate entry in it. Reading them after would leave
        // a sub-agent spawned in the gap judged against a reading that never
        // looked at its conversation.
        let children = conversation_ops::sub_agent_conversation_ids(db, &conversation_id)
            .await
            .map_err(|e| e.to_string())?;
        let mut seen = Vec::with_capacity(children.len() + 1);
        seen.push(coordinator.observe(&conversation_id));
        seen.extend(children.iter().map(|c| coordinator.observe(c)));

        let read = read_once(db, &conversation_id, Live::Holding(&seen)).await?;

        // Two ways this pass can be unusable: something started or stopped in
        // one of the conversations, or the set of conversations itself changed —
        // a run delegated between naming the children and reading them would be
        // judged against no reading at all.
        let same_children = read
            .3
            .iter()
            .map(|r| r.conversation_id.as_str())
            .eq(children.iter().map(String::as_str));
        if same_children && seen.iter().all(|s| coordinator.unchanged_since(s)) {
            settled = Some(read);
            break;
        }
        tracing::debug!(
            conversation_id = %conversation_id,
            attempt,
            "a turn or a sub-agent started or ended mid-snapshot; reading again",
        );
    }

    let (conversation, tree, turns, sub_agent_runs, plan_reviews, acp_notices) = match settled {
        Some(read) => read,
        // Turns are starting and stopping faster than the conversation can be
        // read. Rather than pick one of the passes and hope, this one refuses to
        // call anything interrupted: a crash that really happened is still there
        // at the next open, whereas a live turn labelled as crashed is a lie the
        // user reads now.
        None => {
            tracing::warn!(
                conversation_id = %conversation_id,
                "could not read this conversation and its turns as one state",
            );
            read_once(db, &conversation_id, Live::Unsettled).await?
        }
    };

    let pending_approvals = crate::commands::approval::pending_for(&app, &conversation_id);
    Ok(ConversationSnapshotResponse {
        conversation: conversation.try_into()?,
        tree,
        turns,
        pending_approvals,
        plan_reviews,
        sub_agent_runs,
        acp_notices,
    })
}

/// How many passes before the snapshot gives up on pinning the coordinator down.
///
/// Occupancy changes once when a turn starts and once when it ends, not per
/// token, so a second pass is already unusual and a fourth means something is
/// hammering this process.
const SNAPSHOT_ATTEMPTS: usize = 4;

type SnapshotRead = (
    db::entity::conversation::Model,
    MessageTreeResponse,
    Vec<TurnInfoResponse>,
    Vec<SubAgentRunInfoResponse>,
    crate::commands::plan_review::PlanReviewSummaryListResponse,
    AcpSessionNoticeListResponse,
);

async fn read_once(db: &Db, conversation_id: &str, live: Live<'_>) -> Result<SnapshotRead, String> {
    let live = live.owned();
    db.read(async |tx| read_snapshot(tx, conversation_id, &live).await)
        .await
        .map_err(String::from)
}

/// What the coordinator had to say about the conversations being read, or that
/// it would not hold still long enough to say anything.
///
/// Several conversations, not one: a turn and every sub-agent it delegated to
/// occupy separate entries, and a row is only judged against the reading of its
/// own conversation.
#[derive(Clone)]
enum Live<'a> {
    Holding(&'a [meridian_core::turn::Observed]),
    /// It kept moving. No row is called interrupted on this pass.
    Unsettled,
}

/// The same thing, minus the borrow, for carrying into the read.
#[derive(Clone)]
enum OwnedLive {
    Holding(std::collections::HashMap<String, Option<String>>),
    Unsettled,
}

impl Live<'_> {
    fn owned(&self) -> OwnedLive {
        match self {
            Live::Holding(seen) => OwnedLive::Holding(
                seen.iter()
                    .map(|o| (o.conversation_id().to_string(), o.held().map(str::to_string)))
                    .collect(),
            ),
            Live::Unsettled => OwnedLive::Unsettled,
        }
    }
}

impl OwnedLive {
    /// Whether this row belongs to a turn that stopped without saying so.
    ///
    /// A conversation nobody read is never judged: `Unsettled` means the whole
    /// pass is untrustworthy, and a missing entry means this reader never looked
    /// at that conversation, which is the same thing for the rows in it.
    fn cut_off(&self, turn: &db::entity::turn::Model) -> Result<bool, String> {
        match self {
            OwnedLive::Holding(held) => match held.get(&turn.conversation_id) {
                Some(h) => meridian_core::agent::interrupted::was_cut_off(turn, h.as_deref()),
                None => Ok(false),
            },
            OwnedLive::Unsettled => Ok(false),
        }
    }
}

/// The database half, in one snapshot.
///
/// The snapshot is the point. WAL gives a read transaction a consistent view
/// from its first read, so the head this returns, the rows it selected and the
/// turns it judged all describe the same instant. Read without it, a turn
/// appending a tool result between two of these queries yields a conversation
/// that was never true: a turn recorded as finished sitting above a transcript
/// that stops mid-tool, or a message belonging to a turn the caller has no
/// record of.
async fn read_snapshot(db: &impl Snapshot, conversation_id: &str, live: &OwnedLive) -> Result<SnapshotRead, ReadError> {
    let (conversation, tree) = read_tree_with_conversation(db, conversation_id).await?;
    let mut usage_by_turn = db::sea::ops::usage::turn_summaries(db, conversation_id).await?;
    let turns = db::sea::ops::turn::list_for_conversation(db, conversation_id)
        .await?
        .into_iter()
        .map(|t| {
            let status = effective_status(&t, live)?;
            Ok(TurnInfoResponse {
                trigger: t.trigger,
                status: status.into(),
                usage: usage_by_turn.remove(&t.id).map(Into::into),
                id: t.id,
                phase: t.phase.map(Into::into),
                phase_tool: t.phase_tool,
                error: t.error,
                started_at: t.started_at,
                ended_at: t.ended_at,
            })
        })
        .collect::<Result<Vec<_>, ReadError>>()?;
    let sub_agent_runs = conversation_ops::sub_agent_runs(db, conversation_id)
        .await?
        .into_iter()
        .map(|r| {
            let agent_kind = parse_sub_agent_kind(r.agent_kind.as_deref(), &r.conversation_id)?;
            let status = r.turn.as_ref().map(|turn| effective_status(turn, live)).transpose()?;
            Ok(SubAgentRunInfoResponse {
                status: status.map(Into::into),
                conversation_id: r.conversation_id,
                spawned_by_message_id: r.spawned_by_message_id,
                spawned_by_call_id: r.spawned_by_call_id,
                spawned_turn_id: r.spawned_turn_id,
                agent_kind,
                title: r.title,
                steps: r.steps,
            })
        })
        .collect::<Result<Vec<_>, ReadError>>()?;
    let visible_message_ids = tree.messages.iter().map(|message| message.id.as_str()).collect();
    let plan_reviews =
        crate::commands::plan_review::summaries_for_conversation(db, conversation_id, &visible_message_ids).await?;
    // In the same snapshot as the turns, so an incident filed against a turn
    // is never read beside a turn list that lacks it.
    let acp_notices = db::sea::ops::acp_session_notice::list_for_conversation(db, conversation_id)
        .await?
        .into_iter()
        .map(AcpSessionNoticeInfoResponse::try_from)
        .collect::<Result<Vec<_>, String>>()?;
    Ok((conversation, tree, turns, sub_agent_runs, plan_reviews, acp_notices))
}

/// What the row says, unless the coordinator says otherwise.
///
fn effective_status(turn: &db::entity::turn::Model, live: &OwnedLive) -> Result<CoreTurnStatus, String> {
    let status = turn.status;
    if live.cut_off(turn)? {
        Ok(CoreTurnStatus::Interrupted)
    } else {
        Ok(status)
    }
}

// `load_messages` was here: the same read as the tree, minus the head and the
// branch points, and nothing had called it since the front end started needing
// all three together. `conversation_snapshot` is the only way in now, and a
// second entrance that answers a third of the question is how the two drift.

async fn switch_branch_unless_plan_barrier(
    tx: &WriteTx,
    conversation_id: &str,
    message_id: &str,
) -> Result<bool, DbErr> {
    message_ops::switch_branch(tx, conversation_id, message_id)
        .await
        .map(|_| true)
}

async fn delete_message_unless_plan_barrier(
    tx: &WriteTx,
    conversation_id: &str,
    message_id: &str,
) -> Result<bool, DbErr> {
    message_ops::delete_subtree(tx, conversation_id, message_id)
        .await
        .map(|_| true)
}

#[tauri::command]
pub async fn switch_message_branch(app: tauri::AppHandle, request: MessageBranchSwitchRequest) -> Result<(), String> {
    let MessageBranchSwitchRequest {
        conversation_id,
        message_id,
    } = request;
    let services = app.services();
    let _lease = services
        .turns
        .clone()
        .try_acquire_mutation(&conversation_id, "a branch switch")
        .map_err(|busy| busy.to_string())?;
    services.cache_lifecycle.cancel(&conversation_id);
    services
        .db
        .write(async |tx| switch_branch_unless_plan_barrier(tx, &conversation_id, &message_id).await)
        .await
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn delete_message(app: tauri::AppHandle, request: MessageDeleteRequest) -> Result<(), String> {
    let MessageDeleteRequest { conversation_id, id } = request;
    let services = app.services();
    let _lease = services
        .turns
        .clone()
        .try_acquire_mutation(&conversation_id, "a delete")
        .map_err(|busy| busy.to_string())?;
    services.cache_lifecycle.cancel(&conversation_id);
    services
        .db
        .write(async |tx| delete_message_unless_plan_barrier(tx, &conversation_id, &id).await)
        .await
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn update_message_rating(app: tauri::AppHandle, request: MessageRatingUpdateRequest) -> Result<(), String> {
    let MessageRatingUpdateRequest { id, rating } = request;
    let rating = rating.map(Into::into);
    app.services()
        .db
        .write(async |tx| message_ops::update_rating(tx, &id, rating).await)
        .await
        .map_err(|e| e.to_string())
}

/// What an export may contain: turns somebody took.
///
/// Injected background sits on the active path like everything else, but nobody
/// said it. It has to come off before encoding so a memory block cannot become
/// a training example carrying `<owner_notes>`, which exist on the
/// understanding that they are never quoted back to the person they are about.
fn exportable(path: Vec<message_entity::Model>) -> Result<Vec<message_entity::Model>, String> {
    path.into_iter()
        .filter_map(|message| match db::models::message::MessageRole::parse(&message.role) {
            Ok(db::models::message::MessageRole::Context) => None,
            Ok(_) if message.source.as_deref() == Some("shell") => None,
            Ok(_) => Some(Ok(message)),
            Err(error) => Some(Err(format!("message {} cannot be exported: {error}", message.id))),
        })
        .collect()
}

#[derive(Debug, Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConversationExportFormat {
    Sft,
    Dpo,
}

#[tauri::command]
pub async fn export_conversation(
    app: tauri::AppHandle,
    request: ConversationExportRequest,
) -> Result<ConversationExportResponse, String> {
    let ConversationExportRequest {
        conversation_id,
        format,
        output_path,
    } = request;
    let services = app.services();
    let (path, system_prompt) = services
        .db
        .read(async |tx| {
            let conv = conversation_ops::get(tx, &conversation_id)
                .await?
                .ok_or_else(|| ReadError::Contract(format!("conversation {conversation_id} not found")))?;
            let history = message_ops::list(tx, &conversation_id).await?;
            // The active path only. Exporting every branch would interleave rival
            // answers to the same question into one transcript, and the DPO pairing
            // below walks backwards for a prompt — across a fork it would pick up a
            // question that belongs to a different branch.
            //
            // Unlike the chat path this keeps everything from the root, compacted or
            // not: a summary is a token-budget device, and the rows it stands in for
            // are exactly the training data being exported.
            let ctx = message_ops::active_context(&history, conv.head_message_id.as_deref());
            let system_prompt = match conv.assistant_id.as_deref() {
                Some(assistant_id) => {
                    db::sea::ops::assistant::get(tx, assistant_id)
                        .await?
                        .ok_or_else(|| format!("cannot read export assistant {assistant_id}: it no longer exists"))?
                        .system_prompt
                }
                None => String::new(),
            };
            Ok::<_, ReadError>((ctx.path, system_prompt))
        })
        .await
        .map_err(String::from)?;
    let messages: Vec<message_entity::Model> = exportable(path)?;
    let result: String = {
        fn msg_to_openai(m: &message_entity::Model) -> Result<serde_json::Value, String> {
            let role = db::models::message::MessageRole::parse(&m.role)
                .map_err(|error| format!("message {} cannot be exported: {error}", m.id))?;
            let mut obj = serde_json::json!({ "role": role });
            match role {
                db::models::message::MessageRole::Assistant => {
                    if !m.content.is_empty() {
                        obj["content"] = serde_json::json!(m.content);
                    } else {
                        obj["content"] = serde_json::Value::Null;
                    }
                    // Hidden reasoning is intentionally excluded: exports must
                    // only contain the final visible answer.
                    let tool_calls = parse_stored_tool_calls(m.schema_version, m.tool_calls.as_deref())
                        .map_err(|error| format!("message {} has invalid persisted tool_calls: {error}", m.id))?;
                    if !tool_calls.is_empty() {
                        obj["tool_calls"] = serde_json::json!(
                            tool_calls
                                .iter()
                                .map(|tc| serde_json::json!({
                                    "id": tc.id, "type": "function",
                                    "function": { "name": tc.name, "arguments": tc.arguments }
                                }))
                                .collect::<Vec<_>>()
                        );
                    }
                }
                db::models::message::MessageRole::Tool => {
                    // The text and a count: a training file is no place for
                    // a path into this machine's attachment directory.
                    obj["content"] = serde_json::json!(meridian_core::agent::tool_media::result_text(
                        &m.content,
                        m.schema_version
                    ));
                    let cid = m
                        .tool_call_id
                        .as_ref()
                        .ok_or_else(|| format!("tool message {} is missing tool_call_id", m.id))?;
                    obj["tool_call_id"] = serde_json::json!(cid);
                }
                db::models::message::MessageRole::User => {
                    obj["content"] = serde_json::json!(m.content);
                }
                db::models::message::MessageRole::Context => {
                    return Err(format!("context message {} reached the export encoder", m.id));
                }
            }
            Ok(obj)
        }

        match format {
            ConversationExportFormat::Sft => {
                let mut openai_msgs: Vec<serde_json::Value> = Vec::new();
                if !system_prompt.is_empty() {
                    openai_msgs.push(serde_json::json!({"role": "system", "content": system_prompt}));
                }
                for m in &messages {
                    openai_msgs.push(msg_to_openai(m)?);
                }
                serde_json::to_string(&serde_json::json!({"messages": openai_msgs})).map_err(|e| e.to_string())
            }
            ConversationExportFormat::Dpo => {
                let mut lines = Vec::new();
                // Build context prefix (system + user messages up to each rated assistant msg)
                for (i, m) in messages.iter().enumerate() {
                    if m.role != "assistant" || m.rating.is_none() {
                        continue;
                    }
                    // Find the user message that prompted this response
                    let prompt_msgs: Vec<serde_json::Value> = {
                        let mut p = Vec::new();
                        if !system_prompt.is_empty() {
                            p.push(serde_json::json!({"role": "system", "content": system_prompt}));
                        }
                        // Walk backwards from this assistant message to find the preceding user message
                        let user_idx = messages[..i].iter().rposition(|m| m.role == "user");
                        if let Some(ui) = user_idx {
                            p.push(serde_json::json!({"role": "user", "content": messages[ui].content}));
                        }
                        p
                    };
                    let response = msg_to_openai(m)?;
                    let rating = m.rating.unwrap_or(0);
                    lines.push(serde_json::json!({
                        "prompt": prompt_msgs,
                        "response": [response],
                        "rating": rating,
                    }));
                }
                let result: Vec<String> = lines
                    .iter()
                    .map(|l| serde_json::to_string(l).expect("serializing export rows cannot fail"))
                    .collect();
                Ok(result.join("\n"))
            }
        }
    }?;

    if let Some(ref path) = output_path {
        std::fs::write(path, &result).map_err(|e| e.to_string())?;
    }
    Ok(ConversationExportResponse { path: result })
}

/// Store bytes that arrived without a path, answering with the same part
/// `upload_message_file` produces. Two callers: the remote `/upload` endpoint,
/// and the `bytes` variant of `upload_message_file` below.
pub fn store_uploaded_bytes(
    app_data_dir: &std::path::Path,
    conversation_id: &str,
    file_name: &str,
    bytes: &[u8],
) -> Result<UploadFileResponse, String> {
    let ext = file_name
        .rsplit('.')
        .next()
        .filter(|e| e.len() <= 10 && !e.contains('/') && e.len() < file_name.len())
        .unwrap_or("bin");
    let (dest, uri) = meridian_core::files::alloc_dest(app_data_dir, conversation_id, ext)?;
    std::fs::write(&dest, bytes).map_err(|e| e.to_string())?;
    let mime = mime_guess::from_path(file_name).first_or_octet_stream().to_string();
    Ok(UploadFileResponse::from_stored(uri, mime, file_name.to_string()))
}

#[tauri::command]
pub async fn upload_message_file(
    app: tauri::AppHandle,
    request: MessageFileUploadRequest,
) -> Result<UploadFileResponse, String> {
    use base64::Engine as _;
    let MessageFileUploadRequest {
        conversation_id,
        source,
    } = request;
    let services = app.services();
    let app_data_dir = services.paths.data_dir.clone();

    match source {
        MessageFileUploadSource::Path { file_path } => {
            // Android: handle content:// URIs from SAF file picker
            #[cfg(target_os = "android")]
            if file_path.starts_with("content://") {
                let stat = meridian_core::android_bridge::content_stat(&file_path).await?;
                let original_name = stat.name.unwrap_or_else(|| "file".to_string());
                let ext = original_name
                    .rsplit('.')
                    .next()
                    .filter(|e| e.len() <= 10 && !e.contains('/'))
                    .unwrap_or("bin");
                let (dest_path, uri) = meridian_core::files::alloc_dest(&app_data_dir, &conversation_id, ext)?;
                meridian_core::android_bridge::content_copy(&file_path, dest_path.to_str().ok_or("invalid path")?)
                    .await?;
                let mime = stat.mime.unwrap_or_else(|| {
                    mime_guess::from_path(&original_name)
                        .first_or_octet_stream()
                        .to_string()
                });
                return Ok(UploadFileResponse::from_stored(uri, mime, original_name));
            }

            let src = std::path::Path::new(&file_path);
            let uri = meridian_core::files::store_file(&app_data_dir, &conversation_id, src)?;

            let mime = mime_guess::from_path(src).first_or_octet_stream().to_string();
            let name = src.file_name().and_then(|n| n.to_str()).unwrap_or("file").to_string();

            Ok(UploadFileResponse::from_stored(uri, mime, name))
        }
        MessageFileUploadSource::Bytes { file_name, data_base64 } => {
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(data_base64)
                .map_err(|e| format!("payload is not valid base64: {e}"))?;
            tokio::task::spawn_blocking(move || {
                store_uploaded_bytes(&app_data_dir, &conversation_id, &file_name, &bytes)
            })
            .await
            .map_err(|e| e.to_string())?
        }
    }
}

/// Composer preview of a picture still sitting at the path the picker returned.
/// Asset-protocol scope is `$APPDATA/files/**` only, so Pictures/Desktop paths
/// and Android `content://` URIs cannot be an `<img src>`; this reads the bytes
/// instead. Refuses anything that is not a WebView-renderable image, and
/// anything over the inline-attachment cap, so a preview cannot dump an
/// arbitrary file into JS.
#[tauri::command]
pub async fn read_local_image_preview(request: LocalImagePreviewRequest) -> Result<LocalImagePreviewResponse, String> {
    let LocalImagePreviewRequest { file_path } = request;

    #[cfg(target_os = "android")]
    if file_path.starts_with("content://") {
        return preview_android_content(&file_path).await;
    }

    let path = preview_path_from_request(&file_path);
    let bytes = tokio::task::spawn_blocking(move || read_preview_file(&path))
        .await
        .map_err(|e| e.to_string())??;
    encode_preview(&bytes)
}

fn preview_path_from_request(file_path: &str) -> std::path::PathBuf {
    let Some(rest) = file_path.strip_prefix("file://") else {
        return std::path::PathBuf::from(file_path);
    };
    // `file:///C:/x` — empty authority, the drive letter follows the third slash.
    // `file:///home/a/x` — that third slash is the path root and must stay.
    let path = rest.strip_prefix('/').map_or(rest, |p| {
        let bytes = p.as_bytes();
        if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
            p
        } else {
            rest
        }
    });
    std::path::PathBuf::from(path)
}

fn read_preview_file(path: &std::path::Path) -> Result<Vec<u8>, String> {
    let meta = std::fs::metadata(path).map_err(|e| format!("could not read the image: {e}"))?;
    if !meta.is_file() {
        return Err("not a previewable image".to_string());
    }
    if meta.len() > meridian_core::files::MAX_INLINE_ATTACHMENT_BYTES {
        return Err("image is too large to preview".to_string());
    }
    std::fs::read(path).map_err(|e| format!("could not read the image: {e}"))
}

fn encode_preview(bytes: &[u8]) -> Result<LocalImagePreviewResponse, String> {
    use base64::Engine as _;
    let mime_type = sniff_preview_image(bytes).ok_or_else(|| "not a previewable image".to_string())?;
    Ok(LocalImagePreviewResponse {
        mime_type: mime_type.to_string(),
        data_base64: base64::engine::general_purpose::STANDARD.encode(bytes),
    })
}

/// Magic only. The filename is a hint the frontend already applied; a `.png`
/// of text must not become a data URL.
fn sniff_preview_image(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() >= 8 && bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        return Some("image/png");
    }
    if bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF {
        return Some("image/jpeg");
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return Some("image/gif");
    }
    if bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    if bytes.starts_with(b"BM") {
        return Some("image/bmp");
    }
    if bytes.len() >= 4 && bytes[0] == 0 && bytes[1] == 0 && bytes[2] == 1 && bytes[3] == 0 {
        return Some("image/x-icon");
    }
    if bytes.len() >= 12 && &bytes[4..8] == b"ftyp" {
        let brand = &bytes[8..12];
        if brand == b"avif" || brand == b"avis" {
            return Some("image/avif");
        }
        return None;
    }
    sniff_svg(bytes)
}

fn sniff_svg(bytes: &[u8]) -> Option<&'static str> {
    let mut rest = bytes;
    if rest.starts_with(&[0xEF, 0xBB, 0xBF]) {
        rest = rest.get(3..)?;
    }
    while let Some((&b, tail)) = rest.split_first() {
        if b.is_ascii_whitespace() {
            rest = tail;
        } else {
            break;
        }
    }
    let head = std::str::from_utf8(rest.get(..rest.len().min(1024))?)
        .ok()?
        .to_ascii_lowercase();
    if head.starts_with("<svg") {
        return Some("image/svg+xml");
    }
    if head.starts_with("<?xml") && head.contains("<svg") {
        return Some("image/svg+xml");
    }
    None
}

#[cfg(target_os = "android")]
async fn preview_android_content(file_path: &str) -> Result<LocalImagePreviewResponse, String> {
    let stat = meridian_core::android_bridge::content_stat(file_path).await?;
    if stat
        .size
        .is_some_and(|n| n > meridian_core::files::MAX_INLINE_ATTACHMENT_BYTES)
    {
        return Err("image is too large to preview".to_string());
    }
    let dest = std::env::temp_dir().join(format!("meridian-preview-{}", uuid::Uuid::new_v4()));
    struct Cleanup(std::path::PathBuf);
    impl Drop for Cleanup {
        fn drop(&mut self) {
            let _ = std::fs::remove_file(&self.0);
        }
    }
    let cleanup = Cleanup(dest.clone());
    let dest_str = dest.to_str().ok_or("invalid path")?.to_string();
    meridian_core::android_bridge::content_copy(file_path, &dest_str).await?;
    let path = dest.clone();
    let bytes = tokio::task::spawn_blocking(move || read_preview_file(&path))
        .await
        .map_err(|e| e.to_string())??;
    drop(cleanup);
    encode_preview(&bytes)
}

#[cfg(test)]
mod preview_image_tests {
    use super::*;
    use base64::Engine as _;

    /// 1×1 PNG. Magic plus a real file so `encode_preview` and `read_preview_file` share one fixture.
    const PNG_1X1: &[u8] = &[
        0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00,
        0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1F, 0x15, 0xC4, 0x89, 0x00, 0x00, 0x00,
        0x0D, 0x49, 0x44, 0x41, 0x54, 0x78, 0xDA, 0x63, 0xFC, 0xCF, 0xC0, 0x50, 0x0F, 0x00, 0x04, 0x85, 0x01, 0x80,
        0x84, 0xA9, 0x8C, 0x21, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
    ];

    #[test]
    fn sniff_accepts_renderable_magic() {
        assert_eq!(sniff_preview_image(PNG_1X1), Some("image/png"));
        assert_eq!(sniff_preview_image(&[0xFF, 0xD8, 0xFF, 0xE0]), Some("image/jpeg"));
        assert_eq!(sniff_preview_image(b"GIF89a...."), Some("image/gif"));
        let mut webp = b"RIFF\x00\x00\x00\x00WEBP".to_vec();
        webp.extend_from_slice(&[0, 0, 0, 0]);
        assert_eq!(sniff_preview_image(&webp), Some("image/webp"));
        assert_eq!(sniff_preview_image(b"BM...."), Some("image/bmp"));
        assert_eq!(sniff_preview_image(&[0, 0, 1, 0, 0]), Some("image/x-icon"));
        let mut avif = vec![0, 0, 0, 0];
        avif.extend_from_slice(b"ftypavif");
        assert_eq!(sniff_preview_image(&avif), Some("image/avif"));
        assert_eq!(
            sniff_preview_image(b"<svg xmlns='http://www.w3.org/2000/svg'/>"),
            Some("image/svg+xml")
        );
        assert_eq!(
            sniff_preview_image(b"<?xml version='1.0'?><svg xmlns='http://www.w3.org/2000/svg'/>"),
            Some("image/svg+xml")
        );
        let mut bom = vec![0xEF, 0xBB, 0xBF];
        bom.extend_from_slice(b"  <svg/>");
        assert_eq!(sniff_preview_image(&bom), Some("image/svg+xml"));
    }

    #[test]
    fn sniff_rejects_heic_and_text() {
        let mut heic = vec![0, 0, 0, 0];
        heic.extend_from_slice(b"ftypheic");
        assert_eq!(sniff_preview_image(&heic), None);
        assert_eq!(sniff_preview_image(b"not a png"), None);
        assert_eq!(sniff_preview_image(b""), None);
    }

    #[test]
    fn encode_preview_returns_png_base64() {
        let out = encode_preview(PNG_1X1).unwrap();
        assert_eq!(out.mime_type, "image/png");
        assert_eq!(
            base64::engine::general_purpose::STANDARD
                .decode(&out.data_base64)
                .unwrap(),
            PNG_1X1
        );
    }

    #[test]
    fn encode_preview_rejects_a_png_named_lie() {
        assert_eq!(encode_preview(b"hello").unwrap_err(), "not a previewable image");
    }

    #[test]
    fn read_preview_file_rejects_missing_and_oversize() {
        let missing = std::path::Path::new("C:/meridian-preview-does-not-exist-9f3c.png");
        assert!(
            read_preview_file(missing)
                .unwrap_err()
                .starts_with("could not read the image:")
        );

        let tmp = tempfile::NamedTempFile::new().unwrap();
        tmp.as_file()
            .set_len(meridian_core::files::MAX_INLINE_ATTACHMENT_BYTES + 1)
            .unwrap();
        assert_eq!(
            read_preview_file(tmp.path()).unwrap_err(),
            "image is too large to preview"
        );
    }

    #[test]
    fn read_preview_file_returns_a_small_png() {
        let tmp = tempfile::NamedTempFile::new().unwrap();
        std::fs::write(tmp.path(), PNG_1X1).unwrap();
        assert_eq!(read_preview_file(tmp.path()).unwrap(), PNG_1X1);
    }

    #[test]
    fn preview_path_strips_file_uri() {
        assert_eq!(
            preview_path_from_request("file:///C:/Users/A/photo.jpg").as_os_str(),
            std::path::Path::new("C:/Users/A/photo.jpg").as_os_str()
        );
        assert_eq!(
            preview_path_from_request("file:///home/a/photo.jpg").as_os_str(),
            std::path::Path::new("/home/a/photo.jpg").as_os_str()
        );
        assert_eq!(
            preview_path_from_request(r"C:\Users\A\photo.jpg").as_os_str(),
            std::path::Path::new(r"C:\Users\A\photo.jpg").as_os_str()
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use meridian_core::db::models::turn::{TurnPhase as CoreTurnPhase, TurnStatus as CoreTurnStatus};
    use meridian_core::db::sea::ops::turn;
    use meridian_core::db::sea::{execute_for_tests, sea_test_db};
    use meridian_core::turn::TurnOrigin;

    async fn seed(db: &Db) {
        db.write(async |tx| conversation_ops::create(tx, "c1", Some("t"), None, None, 1).await)
            .await
            .unwrap();
    }

    async fn seed_pending_plan_review(db: &Db) {
        use db::sea::ops::plan_review as plan_ops;
        db.write(async |tx| {
            let document = plan_ops::create_or_resume_document(tx, "c1", 2).await?;
            let appended = plan_ops::append_assistant_revision(
                tx,
                &plan_ops::PlanRevisionAppend {
                    document_id: &document.id,
                    expected_generation: 0,
                    expected_head_sha256: None,
                    content_markdown: "# Plan\n",
                    patch: "first patch",
                    source_message_id: Some("m1"),
                    source_call_id: Some("update-1"),
                    responding_to_suggestion_revision_id: None,
                    now: 3,
                },
            )
            .await?;
            plan_ops::mark_materialization_applied(tx, &appended.materialization.id, 4).await?;
            turn::begin(tx, "turn-1", "c1", TurnOrigin::Desktop, None, 5).await?;
            plan_ops::submit_head_for_review(
                tx,
                &plan_ops::PlanReviewSubmit {
                    document_id: &document.id,
                    expected_generation: appended.document.working_generation,
                    expected_head_sha256: &appended.revision.content_sha256,
                    turn_id: Some("turn-1"),
                    assistant_message_id: Some("m1"),
                    provider_call_id: Some("exit-1"),
                    provider_kind: db::models::plan_review::PlanReviewProviderKind::Native,
                    now: 6,
                },
            )
            .await
        })
        .await
        .unwrap();
    }

    /// The snapshot, read as the command reads it.
    async fn read(db: &Db, live: &OwnedLive) -> Result<SnapshotRead, String> {
        db.read(async |tx| read_snapshot(tx, "c1", live).await)
            .await
            .map_err(String::from)
    }

    #[test]
    fn delegated_run_agent_kind_is_required_and_closed() {
        assert_eq!(
            parse_sub_agent_kind(Some("explore"), "child").unwrap(),
            SubAgentKind::Explore
        );
        assert!(parse_sub_agent_kind(Some("future_agent"), "child").is_err());
        assert!(parse_sub_agent_kind(None, "child").is_err());
    }

    #[test]
    fn message_requests_are_strict_and_ratings_are_closed() {
        let switch: MessageBranchSwitchRequest = serde_json::from_value(serde_json::json!({
            "conversation_id": "conversation-1",
            "message_id": "message-1",
        }))
        .unwrap();
        assert_eq!(switch.conversation_id, "conversation-1");
        assert_eq!(switch.message_id, "message-1");

        assert!(
            serde_json::from_value::<MessageDeleteRequest>(serde_json::json!({
                "conversation_id": "conversation-1",
                "id": "message-1",
                "legacy_cascade": true,
            }))
            .is_err()
        );
        assert!(
            serde_json::from_value::<MessageRatingUpdateRequest>(serde_json::json!({ "id": "message-1" })).is_err()
        );
        assert!(
            serde_json::from_value::<MessageRatingUpdateRequest>(serde_json::json!({
                "id": "message-1",
                "rating": 0,
            }))
            .is_err()
        );
        assert!(
            serde_json::from_value::<ConversationExportRequest>(serde_json::json!({
                "conversation_id": "conversation-1",
                "format": "future_format",
                "output_path": null,
            }))
            .is_err()
        );
        assert!(
            serde_json::from_value::<MessageFileUploadRequest>(serde_json::json!({
                "conversation_id": "conversation-1",
                "source": { "kind": "path", "file_path": "/tmp/a.png" },
            }))
            .is_ok()
        );
        assert!(
            serde_json::from_value::<MessageFileUploadRequest>(serde_json::json!({
                "conversation_id": "conversation-1",
                "source": { "kind": "bytes", "file_name": "a.png", "data_base64": "AA==" },
            }))
            .is_ok()
        );
    }

    #[tokio::test]
    async fn snapshot_surfaces_active_plan_review_even_off_visible_branch() {
        let db = sea_test_db().await;
        seed(&db).await;
        seed_pending_plan_review(&db).await;

        let snapshot = read(&db, &OwnedLive::Unsettled).await.unwrap();
        assert_eq!(
            snapshot.4.len(),
            1,
            "an active review remains recoverable even when its tool card is off the visible branch"
        );
    }

    #[test]
    fn turn_usage_is_explicitly_mapped_and_serializes_decimal_strings() {
        let response = TurnUsageInfoResponse::from(db::sea::ops::usage::TurnUsageSummary {
            messages: 1,
            missing_token_usage_messages: 2,
            incomplete_token_usage_messages: 3,
            input_tokens: 4,
            output_tokens: 5,
            cache_read_tokens: 6,
            cache_write_tokens: 7,
            server_tool_calls: 8,
            input_cost: Some("0.1".parse().unwrap()),
            output_cost: Some("0.2".parse().unwrap()),
            cache_cost: Some("0.3".parse().unwrap()),
            tool_cost: Some("0.4".parse().unwrap()),
            total_cost: Some("1".parse().unwrap()),
            unpriced_token_messages: 9,
            unpriced_input_messages: 10,
            unpriced_output_messages: 11,
            unpriced_cache_messages: 12,
            unpriced_tool_messages: 13,
            estimated_token_messages: 14,
            estimated_tool_messages: 15,
            estimated_messages: 16,
            unpriced_messages: 17,
            metered_messages: 18,
            subscription_messages: 19,
            external_messages: 20,
            pricing_status: db::sea::ops::usage::TurnPricingStatus::LowerBound,
        });
        let value = serde_json::to_value(response).unwrap();
        assert_eq!(value["total_cost"], "1");
        assert_eq!(value["pricing_status"], "lower_bound");
        assert_eq!(value["external_messages"], 20);
        assert_eq!(value.as_object().unwrap().len(), 26);
    }

    /// The notice crosses IPC with its nullable keys present and its closed
    /// enums spelled the way the TypeScript union expects.
    #[test]
    fn acp_session_notice_is_explicitly_mapped() {
        use meridian_core::events::{
            AcpNoticeAction as CoreAction, AcpNoticeCategory as CoreCategory, AcpNoticeSeverity as CoreSeverity,
        };
        let row = |revision: i32| db::entity::acp_session_notice::Model {
            id: "n1".into(),
            conversation_id: "c1".into(),
            turn_id: None,
            notice_id: "sess:notice:1:1".into(),
            revision,
            category: CoreCategory::Limit,
            severity: CoreSeverity::Warning,
            title: "Retrying Claude, attempt 1 of 5.".into(),
            details: None,
            reason: None,
            actions: db::types::Json(vec![CoreAction::Retry, CoreAction::NewSession]),
            created_at: 5,
            updated_at: 6,
        };
        let response = AcpSessionNoticeInfoResponse::try_from(row(2)).unwrap();
        assert_eq!(
            serde_json::to_value(response).unwrap(),
            serde_json::json!({
                "id": "n1",
                "conversation_id": "c1",
                "turn_id": null,
                "notice_id": "sess:notice:1:1",
                "revision": 2,
                "category": "limit",
                "severity": "warning",
                "title": "Retrying Claude, attempt 1 of 5.",
                "details": null,
                "reason": null,
                "actions": ["retry", "new_session"],
                "created_at": 5,
                "updated_at": 6,
            })
        );

        // A stored action list this build cannot read already failed the read
        // (the entity's strict JSON column); a negative revision fails here.
        assert!(AcpSessionNoticeInfoResponse::try_from(row(-1)).is_err());
    }

    #[test]
    fn auto_review_verdict_is_explicitly_mapped() {
        let response = AutoReviewVerdictInfoResponse::from(CoreAutoReviewVerdict {
            outcome: CoreAutoReviewOutcome::Deny,
            risk: Some(CoreAutoReviewRisk::High),
            authorization: Some(CoreAutoReviewAuthorization::Low),
            rationale: Some("outside the requested path".to_string()),
            stage: Some(CoreAutoReviewStage::Investigate),
            model: Some("reviewer".to_string()),
            evidence: vec![CoreAutoReviewEvidence {
                tool: "read_file".to_string(),
                arguments: "{}".to_string(),
            }],
        });
        assert_eq!(
            serde_json::to_value(response).unwrap(),
            serde_json::json!({
                "outcome": "deny",
                "risk": "high",
                "authorization": "low",
                "rationale": "outside the requested path",
                "stage": "investigate",
                "model": "reviewer",
                "evidence": [{"tool": "read_file", "arguments": "{}"}],
            })
        );

        let empty = serde_json::to_value(AutoReviewVerdictInfoResponse::from(CoreAutoReviewVerdict {
            outcome: CoreAutoReviewOutcome::Unreadable,
            risk: None,
            authorization: None,
            rationale: None,
            stage: None,
            model: None,
            evidence: Vec::new(),
        }))
        .unwrap();
        assert_eq!(
            empty,
            serde_json::json!({
                "outcome": "unreadable",
                "risk": null,
                "authorization": null,
                "rationale": null,
                "stage": null,
                "model": null,
                "evidence": [],
            })
        );
    }

    fn exported_row(role: &str, content: &str) -> message_entity::Model {
        message_entity::Model {
            id: role.into(),
            conversation_id: "c1".into(),
            role: role.into(),
            content: content.into(),
            provider_id: None,
            model_id: None,
            response_model_id: None,
            ttft_ms: None,
            generation_ms: None,
            input_tokens: None,
            output_tokens: None,
            tool_calls: None,
            tool_call_id: None,
            sort_order: 0,
            created_at: 0,
            reasoning_content: None,
            rating: None,
            schema_version: 2,
            is_compact_summary: meridian_core::db::types::SqlBool::FALSE,
            sender_id: None,
            parent_id: None,
            compact_anchor_id: None,
            source: None,
            turn_id: None,
            tool_outcome: None,
            cache_read_tokens: None,
            cache_write_tokens: None,
            cache_write_1h_tokens: None,
            server_tool_calls: None,
            provider_name: None,
            provider_state: None,
            auto_review: None,
            tool_diffs: None,
        }
    }

    /// An export is training data. Injected background is not a turn anybody
    /// took, and it carries `<owner_notes>` — the one thing in the whole memory
    /// system that is never meant to be repeated anywhere.
    #[test]
    fn injected_background_is_not_exported() {
        let path = vec![
            exported_row("user", "hi"),
            exported_row("context", "<owner_notes>\n- [general] 他在找工作\n</owner_notes>"),
            exported_row("assistant", "hello"),
        ];

        let kept = exportable(path).unwrap();
        assert_eq!(kept.len(), 2);
        assert!(kept.iter().all(|m| !m.content.contains("找工作")));
        assert!(kept.iter().all(|m| m.role != "context"));
    }

    #[test]
    fn literal_shell_commands_are_not_training_exports() {
        let mut shell = exported_row("user", "!echo $SECRET");
        shell.source = Some("shell".into());
        let kept = exportable(vec![exported_row("user", "explain this"), shell]).unwrap();
        assert_eq!(kept.len(), 1);
        assert_eq!(kept[0].content, "explain this");
    }

    #[test]
    fn export_rejects_unknown_message_roles() {
        let error = exportable(vec![exported_row("future_role", "opaque")]).unwrap_err();
        assert!(error.contains("unknown message role"));
    }

    #[test]
    fn message_dto_is_an_explicit_public_projection() {
        let mut row = exported_row("assistant", "answer");
        row.provider_state = Some("opaque-provider-state".into());
        let json = serde_json::to_value(MessageInfoResponse::try_from(row).unwrap()).unwrap();
        assert_eq!(json["content"], "answer");
        assert_eq!(json["is_compact_summary"], false);
        assert!(json.get("provider_state").is_none());
        assert!(json.get("server_tool_calls").is_none());
        assert!(json.get("schema_version").is_none());
        assert!(!json.to_string().contains("opaque-provider-state"));
    }

    #[test]
    fn injected_context_body_and_source_do_not_cross_the_transcript_boundary() {
        let mut row = exported_row("context", "<owner_notes>private</owner_notes>");
        row.source = Some("memory|full|100.subject|-|".into());
        let json = serde_json::to_value(MessageInfoResponse::try_from(row).unwrap()).unwrap();
        assert_eq!(json["role"], "context");
        assert_eq!(json["content"], "");
        assert_eq!(json["source"], serde_json::Value::Null);
        assert!(!json.to_string().contains("owner_notes"));
        assert!(!json.to_string().contains("100.subject"));
    }

    /// The checklist is frozen the same way memory is, under its own `source`,
    /// and the boundary treats every context row alike: no body, no source.
    /// Narrowed to memory rows, a todo row would cross as a bubble.
    #[test]
    fn a_todo_context_row_crosses_the_boundary_blank() {
        let mut row = exported_row(
            "context",
            "<todo_list>\nTitle: Ship it\n1. [pending] step\n</todo_list>",
        );
        row.source = Some("todo|list".into());
        let json = serde_json::to_value(MessageInfoResponse::try_from(row).unwrap()).unwrap();
        assert_eq!(json["role"], "context");
        assert_eq!(json["content"], "");
        assert_eq!(json["source"], serde_json::Value::Null);
        assert!(!json.to_string().contains("Ship it"));
    }

    #[test]
    fn message_response_normalizes_stored_tool_calls_and_rejects_extensions() {
        let mut row = exported_row("assistant", "");
        row.tool_calls =
            Some(r#"[{"id":"call-1","type":"function","function":{"name":"read_file","arguments":"{}"}}]"#.into());
        let json = serde_json::to_value(MessageInfoResponse::try_from(row).unwrap()).unwrap();
        assert_eq!(json["tool_calls"][0]["function"]["name"], "read_file");

        let mut extended = exported_row("assistant", "");
        extended.tool_calls = Some(
            r#"[{"id":"call-1","type":"function","function":{"name":"read_file","arguments":"{}"},"future":true}]"#
                .into(),
        );
        assert!(MessageInfoResponse::try_from(extended).is_err());
    }

    /// Compaction summaries sit at `sort_order = -1` by design (migration 21),
    /// so a conversation that has ever compacted carries one. Rejecting it here
    /// used to fail the whole snapshot and blank the transcript.
    #[test]
    fn a_compaction_summary_at_negative_sort_order_is_readable() {
        let mut row = exported_row("assistant", "summary");
        row.is_compact_summary = meridian_core::db::types::SqlBool::TRUE;
        row.sort_order = -1;
        let json = serde_json::to_value(MessageInfoResponse::try_from(row).unwrap()).unwrap();
        assert_eq!(json["sort_order"], -1);
        assert_eq!(json["is_compact_summary"], true);
    }

    /// A verdict for a call the row no longer names — revised, or lost to a
    /// crash — is orphaned metadata, not a broken row. It is dropped rather
    /// than taking the transcript down with it.
    #[test]
    fn an_orphaned_auto_review_verdict_is_dropped_not_fatal() {
        let mut row = exported_row("assistant", "");
        row.tool_calls =
            Some(r#"[{"id":"kept","type":"function","function":{"name":"read_file","arguments":"{}"}}]"#.into());
        row.auto_review = Some(
            r#"{"kept":{"outcome":"allow","risk":null,"authorization":null,"rationale":null,"stage":null,"model":null,"evidence":[]},"gone":{"outcome":"allow","risk":null,"authorization":null,"rationale":null,"stage":null,"model":null,"evidence":[]}}"#
                .into(),
        );
        let json = serde_json::to_value(MessageInfoResponse::try_from(row).unwrap()).unwrap();
        assert!(json["auto_review"].get("kept").is_some());
        assert!(json["auto_review"].get("gone").is_none());
    }

    /// The agent's diff crosses IPC typed, with its nullable keys present; an
    /// entry for a call the row does not have is dropped, and a row that is
    /// not an assistant's cannot carry one at all.
    #[test]
    fn tool_diffs_are_mapped_typed_and_orphans_dropped() {
        let mut row = exported_row("assistant", "");
        row.tool_calls =
            Some(r#"[{"id":"kept","type":"function","function":{"name":"Write","arguments":"{}"}}]"#.into());
        row.tool_diffs = Some(
            r#"{"kept":[{"path":"src/lib.rs","old_text":null,"new_text":"fn main() {}","line":1}],
                "gone":[{"path":"x","old_text":"a","new_text":"b","line":null}]}"#
                .into(),
        );
        let json = serde_json::to_value(MessageInfoResponse::try_from(row).unwrap()).unwrap();
        assert_eq!(
            json["tool_diffs"],
            serde_json::json!({ "kept": [{ "path": "src/lib.rs", "old_text": null, "new_text": "fn main() {}", "line": 1 }] })
        );

        let mut corrupt = exported_row("assistant", "");
        corrupt.tool_diffs = Some("not json".into());
        assert!(MessageInfoResponse::try_from(corrupt).is_err());

        let mut user = exported_row("user", "hi");
        user.tool_diffs = Some("{}".into());
        assert!(MessageInfoResponse::try_from(user).is_err());
    }

    #[test]
    fn message_response_rejects_cross_role_fields_and_unknown_sources() {
        let mut user = exported_row("user", "hi");
        user.tool_call_id = Some("call-1".into());
        assert!(MessageInfoResponse::try_from(user).is_err());

        let mut user = exported_row("user", "hi");
        user.source = Some("future_source".into());
        assert!(MessageInfoResponse::try_from(user).is_err());

        let mut tool = exported_row("tool", "done");
        tool.tool_call_id = Some("call-1".into());
        tool.rating = Some(1);
        assert!(MessageInfoResponse::try_from(tool).is_err());
    }

    #[tokio::test]
    async fn remote_agent_persisted_and_reconciled_rows_pass_public_message_contract() {
        use meridian_core::db::sea::ops::{
            conversation as conversation_ops, message as message_ops, remote_agent_session as session_ops,
        };
        use meridian_core::remote_agent::{
            ClientToolExecutionResult, ExposedToolSpec, RemoteAgentAdapter, RemoteAgentConnection,
            RemoteAgentDescriptor, RemoteAgentEvent, RemoteAgentListQuery, RemoteAgentPage, RemoteAuthChallenge,
            RemoteAuthKind, RemoteAuthStatus, RemoteClientToolRef, RemoteMessageRecord, RemoteMessageRole,
            RemoteSessionCreateParams, RemoteSessionCreated, RemoteSessionListQuery, RemoteSessionMeta,
            RemoteSessionPage, RemoteToolCall, RemoteToolConfirmationDecision, RemoteToolConfirmationState,
            RemoteTurnFinishReason, reconcile_conversation,
        };
        use std::sync::Arc;
        use tokio::sync::mpsc;

        struct GateConn(mpsc::Sender<RemoteAgentEvent>);
        #[async_trait::async_trait]
        impl RemoteAgentConnection for GateConn {
            async fn send_user_message(&self, _: &str, _: &str) -> Result<(), String> {
                Ok(())
            }
            async fn request_completion(&self, _: &str, _: &[ExposedToolSpec]) -> Result<(), String> {
                let tx = self.0.clone();
                tokio::spawn(async move {
                    let _ = tx
                        .send(RemoteAgentEvent::AssistantRoundComplete {
                            remote_message_id: "rm-live-a".into(),
                            remote_sequence: Some(10),
                            content: "checking files".into(),
                            reasoning: Some("need to inspect workspace".into()),
                            tool_calls: vec![RemoteToolCall {
                                id: "tc-live-1".into(),
                                name: "mcp_meridian_list_directory".into(),
                                arguments: r#"{"path":"."}"#.into(),
                                confirmation_state: RemoteToolConfirmationState::None,
                                client_tool_ref: Some(RemoteClientToolRef {
                                    label: "meridian".into(),
                                    original_tool_name: "list_directory".into(),
                                }),
                            }],
                            input_tokens: Some(12),
                            output_tokens: Some(8),
                        })
                        .await;
                    let _ = tx
                        .send(RemoteAgentEvent::ServerToolResult {
                            remote_message_id: Some("rm-live-t".into()),
                            remote_sequence: Some(11),
                            tool_call_id: "tc-live-1".into(),
                            content: "README.md".into(),
                            is_error: false,
                        })
                        .await;
                    let _ = tx
                        .send(RemoteAgentEvent::TurnFinished {
                            reason: RemoteTurnFinishReason::Stop,
                            message: None,
                        })
                        .await;
                });
                Ok(())
            }
            async fn send_tool_result(&self, _: &str, _: &ClientToolExecutionResult) -> Result<(), String> {
                Ok(())
            }
            async fn send_tool_confirmation(&self, _: &str, _: &RemoteToolConfirmationDecision) -> Result<(), String> {
                Ok(())
            }
            async fn stop_completion(&self, _: &str) -> Result<(), String> {
                Ok(())
            }
            async fn close(&self) -> Result<(), String> {
                Ok(())
            }
        }

        struct GateAdapter;
        #[async_trait::async_trait]
        impl RemoteAgentAdapter for GateAdapter {
            fn descriptor(&self) -> RemoteAgentDescriptor {
                RemoteAgentDescriptor {
                    id: "gate".into(),
                    display_name: "Gate".into(),
                    auth_kind: RemoteAuthKind::DeviceCode,
                    base_url: None,
                }
            }
            async fn start_auth(&self, _: &meridian_core::services::Services) -> Result<RemoteAuthChallenge, String> {
                unimplemented!()
            }
            async fn cancel_auth(&self) -> Result<(), String> {
                Ok(())
            }
            async fn auth_status(&self, _: &meridian_core::services::Services) -> Result<RemoteAuthStatus, String> {
                unimplemented!()
            }
            async fn disconnect(&self, _: &meridian_core::services::Services) -> Result<(), String> {
                Ok(())
            }
            async fn list_agents(
                &self,
                _: &meridian_core::services::Services,
                _: RemoteAgentListQuery,
            ) -> Result<RemoteAgentPage, String> {
                unimplemented!()
            }
            async fn list_sessions(
                &self,
                _: &meridian_core::services::Services,
                _: RemoteSessionListQuery,
            ) -> Result<RemoteSessionPage, String> {
                unimplemented!()
            }
            async fn create_session(
                &self,
                _: &meridian_core::services::Services,
                _: RemoteSessionCreateParams,
            ) -> Result<RemoteSessionCreated, String> {
                unimplemented!()
            }
            async fn fetch_session_meta(
                &self,
                _: &meridian_core::services::Services,
                id: &str,
            ) -> Result<RemoteSessionMeta, String> {
                Ok(RemoteSessionMeta {
                    remote_session_id: id.into(),
                    title: "Gate".into(),
                    remote_agent_id: "a1".into(),
                    remote_agent_name: "Agent".into(),
                    message_count: 3,
                    adapter_state_json: None,
                })
            }
            async fn fetch_messages(
                &self,
                _: &meridian_core::services::Services,
                _: &str,
                offset: i64,
                _: i64,
            ) -> Result<Vec<RemoteMessageRecord>, String> {
                if offset > 0 {
                    return Ok(vec![]);
                }
                Ok(vec![
                    RemoteMessageRecord {
                        remote_message_id: "rm-1".into(),
                        remote_sequence: 1,
                        role: RemoteMessageRole::User,
                        content: "from remote".into(),
                        reasoning: None,
                        tool_calls: vec![],
                        tool_call_id: None,
                        tool_is_error: None,
                        created_at_ms: 1000,
                    },
                    RemoteMessageRecord {
                        remote_message_id: "rm-2".into(),
                        remote_sequence: 2,
                        role: RemoteMessageRole::Assistant,
                        content: "reply".into(),
                        reasoning: Some("reconciled thought".into()),
                        tool_calls: vec![
                            RemoteToolCall {
                                id: "tc-1".into(),
                                name: "mcp_meridian_read_file".into(),
                                arguments: r#"{"path":"README.md"}"#.into(),
                                confirmation_state: RemoteToolConfirmationState::None,
                                client_tool_ref: Some(RemoteClientToolRef {
                                    label: "meridian".into(),
                                    original_tool_name: "read_file".into(),
                                }),
                            },
                            RemoteToolCall {
                                id: "tc-2".into(),
                                name: "web_search".into(),
                                arguments: r#"{"query":"meridian"}"#.into(),
                                confirmation_state: RemoteToolConfirmationState::None,
                                client_tool_ref: None,
                            },
                        ],
                        tool_call_id: None,
                        tool_is_error: None,
                        created_at_ms: 2000,
                    },
                    RemoteMessageRecord {
                        remote_message_id: "rm-3".into(),
                        remote_sequence: 3,
                        role: RemoteMessageRole::Tool,
                        content: "tool output".into(),
                        reasoning: None,
                        tool_calls: vec![],
                        tool_call_id: Some("tc-1".into()),
                        tool_is_error: Some(false),
                        created_at_ms: 3000,
                    },
                ])
            }
            async fn connect(
                &self,
                _: &meridian_core::services::Services,
                _: &str,
                _: Vec<ExposedToolSpec>,
            ) -> Result<(Box<dyn RemoteAgentConnection>, mpsc::Receiver<RemoteAgentEvent>), String> {
                let (tx, rx) = mpsc::channel(16);
                Ok((Box::new(GateConn(tx)), rx))
            }
        }

        let dir = tempfile::tempdir().unwrap();
        let services = meridian_core::services::bare_services(dir.path()).await;
        services.remote_agents.register(Arc::new(GateAdapter));
        services
            .db
            .write(async |tx| {
                let conv = db::entity::conversation::Model {
                    id: "c-gate".into(),
                    title: Some("Gate".into()),
                    assistant_id: None,
                    is_pinned: db::types::SqlBool::FALSE,
                    is_archived: db::types::SqlBool::FALSE,
                    message_count: 0,
                    created_at: 1,
                    updated_at: 1,
                    project_id: None,
                    thinking_level: None,
                    fast_mode: db::types::SqlBool::FALSE,
                    mode: None,
                    head_message_id: None,
                    accept_edits: db::types::SqlBool::FALSE,
                    parent_conversation_id: None,
                    spawned_by_message_id: None,
                    spawned_by_call_id: None,
                    spawned_turn_id: None,
                    agent_kind: Some(meridian_core::remote_agent::AGENT_KIND.into()),
                    agent_provider_id: None,
                    agent_model_id: None,
                    logical_model_id: None,
                    deployment_id: None,
                };
                conversation_ops::insert(tx, conv).await?;
                session_ops::upsert(
                    tx,
                    session_ops::RemoteAgentSessionUpsert {
                        conversation_id: "c-gate".into(),
                        adapter_kind: "gate".into(),
                        remote_session_id: "rs-gate".into(),
                        remote_agent_id: "a1".into(),
                        remote_agent_name: "Agent".into(),
                        cwd: dir.path().to_string_lossy().into_owned(),
                        adapter_state_json: None,
                    },
                    1,
                )
                .await
            })
            .await
            .unwrap();

        // Both reconciled rows and live send_prompt rows must pass the shell's strict DTO boundary.
        let _ = reconcile_conversation(&services, &GateAdapter, "c-gate").await.unwrap();
        services
            .remote_agents
            .send_prompt(&services, "c-gate", "live prompt", None)
            .await
            .unwrap();

        let rows = message_ops::list(&services.db, "c-gate").await.unwrap();
        assert_eq!(rows.len(), 6);
        let mut assistant_tool_names = Vec::new();
        for row in rows {
            let public = MessageInfoResponse::try_from(row)
                .expect("every remote_agent persisted row must pass MessageInfoResponse::try_from");
            if let Some(calls) = public.tool_calls {
                assistant_tool_names.extend(calls.into_iter().map(|c| c.function.name));
            }
        }
        assert_eq!(assistant_tool_names, vec!["read_file", "web_search", "list_directory"]);
    }

    #[test]
    fn context_descriptor_does_not_expose_content_or_metadata() {
        let row = db::entity::message_context_item::Model {
            id: "context-1".into(),
            message_id: "user".into(),
            position: 0,
            kind: CoreMessageContextKind::ShellOutput,
            content: "secret output".into(),
            display_path: None,
            line_start: None,
            line_end: None,
            content_hash: "secret hash".into(),
            byte_count: 13,
            line_count: 1,
            token_count: 3,
            truncated: db::types::SqlBool::FALSE,
            metadata: Some(r#"{"command":"secret"}"#.into()),
            created_at: 1,
        };
        let json = serde_json::to_value(MessageContextInfoResponse::try_from(row).unwrap()).unwrap();
        assert!(json.get("content").is_none());
        assert!(json.get("content_hash").is_none());
        assert!(json.get("metadata").is_none());
        assert!(json.get("created_at").is_none());
    }

    #[test]
    fn upload_response_is_a_closed_tagged_union() {
        assert_eq!(
            serde_json::to_value(UploadFileResponse::from_stored(
                "file://image".into(),
                "image/png".into(),
                "image.png".into(),
            ))
            .unwrap(),
            serde_json::json!({"type":"image_url","image_url":{"url":"file://image"}})
        );
        assert_eq!(
            serde_json::to_value(UploadFileResponse::from_stored(
                "file://doc".into(),
                "application/pdf".into(),
                "doc.pdf".into(),
            ))
            .unwrap(),
            serde_json::json!({
                "type":"file",
                "file":{"url":"file://doc","mime_type":"application/pdf","name":"doc.pdf"}
            })
        );
    }

    /// One conversation's reading, in the shape the snapshot carries several of.
    fn holding(conversation_id: &str, held: Option<&str>) -> OwnedLive {
        OwnedLive::Holding(
            [(conversation_id.to_string(), held.map(str::to_string))]
                .into_iter()
                .collect(),
        )
    }

    async fn snapshot(db: &Db, held: Option<&str>) -> Vec<TurnInfoResponse> {
        read(db, &holding("c1", held)).await.unwrap().2
    }

    /// When the coordinator will not hold still, nothing is called interrupted.
    /// A crash that really happened is still on record at the next open; a live
    /// turn labelled as crashed is a lie the user reads now.
    async fn unsettled(db: &Db) -> Vec<TurnInfoResponse> {
        read(db, &OwnedLive::Unsettled).await.unwrap().2
    }

    /// The whole reason the status is decided here rather than in the front
    /// end. A killed turn leaves `running` behind, and reconciliation only
    /// rewrites those at startup — so the column alone would have a turn that
    /// died an hour ago read as one still in progress.
    #[tokio::test]
    async fn a_running_turn_nobody_holds_is_reported_as_interrupted() {
        let db = sea_test_db().await;
        seed(&db).await;
        db.write(async |tx| {
            turn::begin(tx, "t1", "c1", TurnOrigin::Desktop, None, 1000).await?;
            turn::set_phase(tx, "t1", CoreTurnPhase::RunningTool, Some("edit_file"), 1001).await
        })
        .await
        .unwrap();

        let dead = snapshot(&db, None).await;
        assert_eq!(dead[0].status, TurnStatus::Interrupted);
        assert_eq!(dead[0].phase, Some(TurnPhase::RunningTool));
        assert_eq!(dead[0].phase_tool.as_deref(), Some("edit_file"));

        // And the same row, while it really is running, is not.
        let live = snapshot(&db, Some("t1")).await;
        assert_eq!(live[0].status, TurnStatus::Running);
    }

    /// The coordinator is per conversation, so holding *a* turn is not holding
    /// *this* one — a new turn must not vouch for the dead one before it.
    #[tokio::test]
    async fn a_newer_turn_does_not_vouch_for_an_older_one() {
        let db = sea_test_db().await;
        seed(&db).await;
        db.write(async |tx| {
            turn::begin(tx, "dead", "c1", TurnOrigin::Desktop, None, 1000).await?;
            turn::begin(tx, "live", "c1", TurnOrigin::Desktop, None, 2000).await
        })
        .await
        .unwrap();

        let turns = snapshot(&db, Some("live")).await;
        assert_eq!(
            turns.iter().map(|t| t.status.as_str()).collect::<Vec<_>>(),
            ["interrupted", "running"]
        );
        assert_eq!(turns[0].id, "dead", "oldest first, as the transcript reads");
    }

    /// A turn that reached an ending said so, and the coordinator has no
    /// opinion to add.
    #[tokio::test]
    async fn a_finished_turn_keeps_the_ending_it_recorded() {
        let db = sea_test_db().await;
        seed(&db).await;
        db.write(async |tx| {
            for (id, status, error) in [
                ("done", CoreTurnStatus::Done, None),
                ("stopped", CoreTurnStatus::Cancelled, None),
                ("broke", CoreTurnStatus::Failed, Some("API Key not set")),
            ] {
                turn::begin(tx, id, "c1", TurnOrigin::Desktop, None, 1000).await?;
                turn::finish(tx, id, status, error, 1500).await?;
            }
            Ok::<_, DbErr>(())
        })
        .await
        .unwrap();

        let turns = snapshot(&db, None).await;
        assert_eq!(
            turns.iter().map(|t| t.status.as_str()).collect::<Vec<_>>(),
            ["done", "cancelled", "failed"]
        );
        assert_eq!(turns[2].error.as_deref(), Some("API Key not set"));
        assert!(turns.iter().all(|t| t.ended_at == Some(1500)));
    }

    /// Stored first-party state is a closed contract. A later status cannot be
    /// interpreted by this build, so the snapshot fails rather than inventing
    /// an ending or treating the turn as live.
    #[tokio::test]
    async fn a_status_this_build_does_not_know_is_rejected() {
        let db = sea_test_db().await;
        seed(&db).await;
        db.write(async |tx| turn::begin(tx, "t1", "c1", TurnOrigin::Desktop, None, 1000).await)
            .await
            .unwrap();
        execute_for_tests(&db, "UPDATE turns SET status = 'from_the_future' WHERE id = 't1'")
            .await
            .unwrap();

        let error = read(&db, &holding("c1", None))
            .await
            .err()
            .expect("the unknown status must fail the snapshot");
        assert!(error.contains("unknown turn status 'from_the_future'"), "{error}");
    }

    /// The pass the retry loop throws away, and what it falls back to.
    ///
    /// A turn that started after the coordinator was read has a `running` row
    /// and no lease as far as this pass knows, which is indistinguishable from
    /// one that stopped without saying so. The revision check is what catches
    /// it; this is what the read looks like once it has been caught and cannot
    /// be settled.
    #[tokio::test]
    async fn an_unsettled_read_calls_nothing_interrupted() {
        let db = sea_test_db().await;
        seed(&db).await;
        db.write(async |tx| {
            turn::begin(tx, "t1", "c1", TurnOrigin::Desktop, None, 1000).await?;
            turn::begin(tx, "t2", "c1", TurnOrigin::Desktop, None, 2000).await?;
            turn::finish(tx, "t2", CoreTurnStatus::Done, None, 2500).await
        })
        .await
        .unwrap();

        // Believed, `t1` reads as interrupted.
        assert_eq!(snapshot(&db, None).await[0].status, TurnStatus::Interrupted);
        // Unsettled, it reads as what the row says and nothing is invented.
        let turns = unsettled(&db).await;
        assert_eq!(
            turns.iter().map(|t| t.status.as_str()).collect::<Vec<_>>(),
            ["running", "done"]
        );
    }

    /// One read, one state: the turns are the turns of the tree that came back
    /// with them, and the head names a row that is in it.
    #[tokio::test]
    async fn the_tree_and_the_turns_describe_the_same_conversation() {
        let db = sea_test_db().await;
        seed(&db).await;
        db.write(async |tx| {
            turn::begin(tx, "t1", "c1", TurnOrigin::Desktop, None, 1000).await?;
            let row = message_entity::Model {
                turn_id: Some("t1".into()),
                ..message_ops::new_row("m1", "c1", "user", "hi", 1)
            };
            message_ops::append(tx, row, None).await
        })
        .await
        .unwrap();
        execute_for_tests(
            &db,
            "INSERT INTO audit_messages
                (id, recorded_at, message_id, conversation_id, turn_id, turn_origin,
                 role, content, provider_id, model_id, input_tokens, output_tokens,
                 created_at, input_price, output_price, billing_mode)
             VALUES
                ('a1', 2, 'reply-1', 'c1', 't1', 'desktop', 'assistant', '',
                 'p1', 'm1', 1000000, 0, 2, '10', '20', 'metered')",
        )
        .await
        .unwrap();

        let (conv, tree, turns, runs, plan_reviews, acp_notices) = read(&db, &holding("c1", Some("t1"))).await.unwrap();
        assert!(acp_notices.is_empty(), "a native conversation reports no incidents");

        assert_eq!(conv.id, "c1");
        // The user row and its audit copy, both through the append.
        assert_eq!(tree.messages.len(), 1);
        assert_eq!(tree.messages[0].turn_id.as_deref(), Some("t1"));
        assert_eq!(tree.head_message_id.as_deref(), Some(tree.messages[0].id.as_str()));
        assert_eq!(turns.len(), 1);
        assert_eq!(turns[0].id, "t1");
        let usage = turns[0].usage.as_ref().expect("the audit-backed turn cost is attached");
        assert_eq!(usage.pricing_status, TurnPricingStatus::Exact);
        assert_eq!(
            usage.total_cost,
            Some("10".parse::<meridian_core::decimal::Decimal>().unwrap())
        );
        assert!(runs.is_empty(), "a conversation that never delegated has no runs");
        assert!(
            plan_reviews.is_empty(),
            "a conversation without plan reviews has no review cards"
        );
    }

    /// A sub-agent occupies its own conversation, so the parent's revision does
    /// not move when its lease is taken or dropped. Judging the child's row
    /// against the parent's reading would leave a run that died in a panic
    /// spinning on the card for ever.
    #[tokio::test]
    async fn a_child_that_stopped_without_saying_so_is_judged_against_its_own_conversation() {
        let db = sea_test_db().await;
        seed(&db).await;
        db.write(async |tx| {
            conversation_ops::insert(
                tx,
                db::entity::conversation::Model {
                    title: Some("look it up".into()),
                    parent_conversation_id: Some("c1".into()),
                    spawned_by_message_id: Some("m1".into()),
                    spawned_by_call_id: Some("0".into()),
                    spawned_turn_id: Some("t-child".into()),
                    agent_kind: Some("explore".into()),
                    ..conversation_ops::new_row("child", 10)
                },
            )
            .await?;
            turn::begin(tx, "t-child", "child", TurnOrigin::SubAgent, None, 10).await
        })
        .await
        .unwrap();

        // The parent is being read while it holds its own turn. Nobody holds the
        // child's, so the child's `running` row is a run that stopped.
        let live = OwnedLive::Holding(
            [("c1".to_string(), Some("t1".to_string())), ("child".to_string(), None)]
                .into_iter()
                .collect(),
        );
        let runs = read(&db, &live).await.unwrap().3;
        assert_eq!(runs[0].agent_kind, SubAgentKind::Explore);
        assert_eq!(runs[0].status, Some(TurnStatus::Interrupted));

        // Still held: still running.
        let live = OwnedLive::Holding(
            [
                ("c1".to_string(), None),
                ("child".to_string(), Some("t-child".to_string())),
            ]
            .into_iter()
            .collect(),
        );
        let runs = read(&db, &live).await.unwrap().3;
        assert_eq!(runs[0].status, Some(TurnStatus::Running));

        // And when the coordinator would not hold still, no run is accused.
        let runs = read(&db, &OwnedLive::Unsettled).await.unwrap().3;
        assert_eq!(runs[0].status, Some(TurnStatus::Running));
    }
}
