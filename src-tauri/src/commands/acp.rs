//! Driving hosted ACP v1 coding agents from the window.
//!
//! Thin on purpose: everything these do lives in `meridian_core::acp`, because
//! a session has to be startable from something without a window before this is
//! more than one frontend's feature.

use std::collections::BTreeMap;

use crate::ServicesExt;
use crate::commands::model_config::RequiredNullable;
use meridian_core::acp::{self, AcpAgentProfile};
use meridian_core::db::entity::acp_agent::AcpBuiltinKind;
use meridian_core::db::sea::ops::acp_agent as acp_agent_ops;
use meridian_core::util::{double_option, now_ms};

#[cfg(not(target_os = "android"))]
#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AcpSessionOpenRequest {
    pub cwd: String,
    pub agent_id: RequiredNullable<String>,
}

#[cfg(not(target_os = "android"))]
#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AcpPromptSendRequest {
    pub conversation_id: String,
    pub message: String,
    pub turn_id: RequiredNullable<String>,
    pub context_refs: RequiredNullable<Vec<meridian_core::workspace::reference::WorkspaceReferenceRequest>>,
    /// Conversations dragged into the composer, as ids — validated on their
    /// own terms, since a drag leaves no `@` marker for reconcile to hold.
    pub conversation_refs: RequiredNullable<Vec<String>>,
}

#[cfg(not(target_os = "android"))]
#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AcpSessionAttachRequest {
    pub conversation_id: String,
    pub session_id: String,
    pub cwd: String,
}

#[cfg(not(target_os = "android"))]
#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AcpSessionReadRequest {
    pub conversation_id: String,
}

#[cfg(not(target_os = "android"))]
#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AcpTurnStopRequest {
    pub conversation_id: String,
}

#[cfg(not(target_os = "android"))]
#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AcpSessionCloseRequest {
    pub conversation_id: String,
}

#[cfg(not(target_os = "android"))]
#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AcpSessionListRequest {
    /// Which configured ACP agent profile to query (`null` uses the default).
    pub agent_id: RequiredNullable<String>,
    /// `None` means every project. A present value narrows discovery to that
    /// directory and its worktrees.
    pub cwd: RequiredNullable<String>,
}

#[cfg(not(target_os = "android"))]
#[derive(Debug, Clone, serde::Serialize)]
pub struct AcpDiscoveredSessionInfoResponse {
    pub session_id: String,
    pub cwd: String,
    pub title: Option<String>,
    pub updated_at: Option<String>,
    pub owned_by: Option<String>,
}

#[cfg(not(target_os = "android"))]
impl From<acp::import::DiscoveredSession> for AcpDiscoveredSessionInfoResponse {
    fn from(session: acp::import::DiscoveredSession) -> Self {
        Self {
            session_id: session.session_id,
            cwd: session.cwd,
            title: session.title,
            updated_at: session.updated_at,
            owned_by: session.owned_by,
        }
    }
}

#[cfg(not(target_os = "android"))]
pub type AcpDiscoveredSessionListResponse = Vec<AcpDiscoveredSessionInfoResponse>;

#[cfg(not(target_os = "android"))]
#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AcpImportSessionRequest {
    pub agent_id: RequiredNullable<String>,
    pub session_id: String,
    pub cwd: String,
    /// Nullable keys are still required: absence is not another spelling of
    /// `null` in a first-party request.
    pub title: RequiredNullable<String>,
    pub updated_at: RequiredNullable<String>,
}

#[cfg(not(target_os = "android"))]
impl From<AcpImportSessionRequest> for acp::import::ImportRequest {
    fn from(session: AcpImportSessionRequest) -> Self {
        Self {
            agent_id: session.agent_id.0,
            session_id: session.session_id,
            cwd: session.cwd,
            title: session.title.0,
            updated_at: session.updated_at.0,
        }
    }
}

#[cfg(not(target_os = "android"))]
#[derive(Debug, Clone, serde::Serialize)]
pub struct AcpImportSessionResponse {
    pub conversation_id: String,
    pub truncated: bool,
    pub messages: usize,
}

#[cfg(not(target_os = "android"))]
impl From<acp::import::ImportedSession> for AcpImportSessionResponse {
    fn from(response: acp::import::ImportedSession) -> Self {
        Self {
            conversation_id: response.conversation_id,
            truncated: response.truncated,
            messages: response.messages,
        }
    }
}

#[cfg(not(target_os = "android"))]
#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AcpSessionConfigReadRequest {
    pub conversation_id: String,
}

#[cfg(not(target_os = "android"))]
#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AcpSessionConfigUpdateRequest {
    pub conversation_id: String,
    pub config_id: String,
    /// ACP defines config values as protocol-owned JSON. The shell keeps that
    /// dynamic leaf but closes the surrounding first-party request object.
    pub value: serde_json::Value,
}

#[cfg(not(target_os = "android"))]
#[derive(Debug, Clone, serde::Serialize)]
pub struct AcpConfigOptionValueInfoResponse {
    pub value: String,
    pub name: String,
    pub description: Option<String>,
}

#[cfg(not(target_os = "android"))]
impl From<acp::protocol::ConfigOptionValue> for AcpConfigOptionValueInfoResponse {
    fn from(value: acp::protocol::ConfigOptionValue) -> Self {
        Self {
            value: value.value,
            name: value.name,
            description: value.description,
        }
    }
}

#[cfg(not(target_os = "android"))]
#[derive(Debug, Clone, serde::Serialize)]
pub struct AcpConfigOptionInfoResponse {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
    pub category: Option<String>,
    #[serde(rename = "type")]
    pub kind: Option<String>,
    pub current_value: Option<serde_json::Value>,
    pub options: Vec<AcpConfigOptionValueInfoResponse>,
}

#[cfg(not(target_os = "android"))]
impl From<acp::protocol::SessionConfigOption> for AcpConfigOptionInfoResponse {
    fn from(option: acp::protocol::SessionConfigOption) -> Self {
        Self {
            id: option.id,
            name: option.name,
            description: option.description,
            category: option.category,
            kind: option.kind,
            current_value: option.current_value,
            options: option.options.into_iter().map(Into::into).collect(),
        }
    }
}

#[cfg(not(target_os = "android"))]
pub type AcpConfigOptionListResponse = Vec<AcpConfigOptionInfoResponse>;

#[cfg(not(target_os = "android"))]
pub type AcpLiveConversationIdsResponse = Vec<String>;

#[cfg(not(target_os = "android"))]
#[derive(Debug, Clone, serde::Serialize)]
pub struct AcpAgentInfoResponse {
    pub id: String,
    pub name: String,
    pub builtin_kind: Option<AcpBuiltinKind>,
    pub command: String,
    pub args: Vec<String>,
    pub env: BTreeMap<String, String>,
    pub registry_id: Option<String>,
    pub enabled: bool,
    pub is_default: bool,
    pub sort_order: i32,
    pub created_at: i64,
    pub updated_at: i64,
}

#[cfg(not(target_os = "android"))]
impl From<AcpAgentProfile> for AcpAgentInfoResponse {
    fn from(profile: AcpAgentProfile) -> Self {
        Self {
            id: profile.id,
            name: profile.name,
            builtin_kind: profile.builtin_kind,
            command: profile.command,
            args: profile.args,
            env: profile.env,
            registry_id: profile.registry_id,
            enabled: profile.enabled,
            is_default: profile.is_default,
            sort_order: profile.sort_order,
            created_at: profile.created_at,
            updated_at: profile.updated_at,
        }
    }
}

#[cfg(not(target_os = "android"))]
pub type AcpAgentListResponse = Vec<AcpAgentInfoResponse>;

#[cfg(not(target_os = "android"))]
#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AcpAgentCreateRequest {
    pub name: String,
    pub command: String,
    pub args: Vec<String>,
    pub env: BTreeMap<String, String>,
    pub registry_id: RequiredNullable<String>,
    pub enabled: bool,
    pub is_default: bool,
}

#[cfg(not(target_os = "android"))]
#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AcpAgentUpdateRequest {
    pub id: String,
    pub name: Option<String>,
    pub command: Option<String>,
    pub args: Option<Vec<String>>,
    pub env: Option<BTreeMap<String, String>>,
    #[serde(default, deserialize_with = "double_option")]
    pub registry_id: Option<Option<String>>,
    pub enabled: Option<bool>,
    pub is_default: Option<bool>,
    pub sort_order: Option<i32>,
}

#[cfg(not(target_os = "android"))]
#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AcpAgentDeleteRequest {
    pub id: String,
}

#[cfg(not(target_os = "android"))]
#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AcpAgentTestRequest {
    pub id: String,
}

#[cfg(not(target_os = "android"))]
#[derive(Debug, Clone, serde::Serialize)]
pub struct AcpAuthMethodInfoResponse {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
    pub method_type: String,
    pub args: Vec<String>,
    pub env: BTreeMap<String, String>,
    pub sensitive_env_keys: Vec<String>,
}

#[cfg(not(target_os = "android"))]
impl From<meridian_core::events::AcpAuthMethodEvent> for AcpAuthMethodInfoResponse {
    fn from(method: meridian_core::events::AcpAuthMethodEvent) -> Self {
        Self {
            id: method.id,
            name: method.name,
            description: method.description,
            method_type: method.method_type,
            args: method.args,
            env: method.env,
            sensitive_env_keys: method.sensitive_env_keys,
        }
    }
}

/// What a working adapter says about itself on `initialize`.
#[cfg(not(target_os = "android"))]
#[derive(Debug, Clone, serde::Serialize)]
pub struct AcpCheckResponse {
    pub ok: bool,
    /// The adapter's name and version, when it got far enough to say.
    pub agent: Option<String>,
    pub protocol_version: Option<u32>,
    pub load_session: bool,
    pub resume_session: bool,
    pub list_sessions: bool,
    pub close_session: bool,
    pub http_mcp: bool,
    pub supports_logout: bool,
    pub supports_terminal_auth: bool,
    pub supports_auto_review: bool,
    pub auth_methods: Vec<AcpAuthMethodInfoResponse>,
    /// Present exactly when `ok` is false. Carries the adapter's own stderr,
    /// which is where "command not found" and a stack trace both end up.
    pub error: Option<String>,
}

#[cfg(not(target_os = "android"))]
#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AcpAuthStartRequest {
    pub agent_id: String,
    pub method_id: String,
}

#[cfg(not(target_os = "android"))]
#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AcpAuthDisconnectRequest {
    pub agent_id: String,
}

#[cfg(not(target_os = "android"))]
#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AcpTerminalAuthStartRequest {
    pub agent_id: String,
    pub method_id: String,
    pub confirm_sensitive_env: bool,
    pub cols: u16,
    pub rows: u16,
}

#[cfg(not(target_os = "android"))]
#[derive(Debug, Clone, serde::Serialize)]
pub struct AcpTerminalAuthStartResponse {
    pub auth_session_id: String,
    pub program: String,
    pub args: Vec<String>,
    pub env_keys: Vec<String>,
}

#[cfg(not(target_os = "android"))]
#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AcpTerminalInputSendRequest {
    pub auth_session_id: String,
    pub data: String,
}

#[cfg(not(target_os = "android"))]
#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AcpTerminalSizeUpdateRequest {
    pub auth_session_id: String,
    pub cols: u16,
    pub rows: u16,
}

#[cfg(not(target_os = "android"))]
#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AcpTerminalAuthStopRequest {
    pub auth_session_id: String,
}

#[cfg(not(target_os = "android"))]
fn validate_env_map(env: &BTreeMap<String, String>) -> Result<(), String> {
    for key in env.keys() {
        let trimmed = key.trim();
        if trimmed.is_empty() || trimmed != key {
            return Err("environment variable names cannot be empty or padded with whitespace".into());
        }
        if key.contains('=') || key.contains('\0') {
            return Err(format!("environment variable name `{key}` contains invalid characters"));
        }
        if key.to_ascii_uppercase().starts_with("MERIDIAN_") {
            return Err(format!("environment variable `{key}` is reserved by Meridian"));
        }
    }
    Ok(())
}

/// Start an adapter in `cwd` and give it a conversation. Returns the
/// conversation id, which is what everything else here is keyed by.
#[cfg(not(target_os = "android"))]
#[tauri::command]
pub async fn open_acp_session(app: tauri::AppHandle, request: AcpSessionOpenRequest) -> Result<String, String> {
    let cwd = request.cwd.trim();
    if cwd.is_empty() {
        return Err("choose a folder for the session to work in".into());
    }
    // Checked here rather than left to the adapter: `session/new` with a
    // directory that does not exist fails with the adapter's own wording, in
    // the middle of a JSON-RPC error, which reads as a protocol fault.
    if !std::path::Path::new(cwd).is_dir() {
        return Err(format!("`{cwd}` is not a folder"));
    }
    let services = app.services();
    Box::pin(acp::open_session(&services, cwd, request.agent_id.0.as_deref())).await
}

/// Send one prompt and run the turn to completion.
///
/// Awaited rather than spawned, exactly like `start_chat`: the answer arrives on
/// `chat-stream` while this call is still outstanding, and its return is how the
/// caller learns the turn is over and whether it failed.
#[cfg(not(target_os = "android"))]
#[tauri::command]
pub async fn send_acp_prompt(app: tauri::AppHandle, request: AcpPromptSendRequest) -> Result<(), String> {
    Box::pin(async move {
        let AcpPromptSendRequest {
            conversation_id,
            message,
            turn_id,
            context_refs,
            conversation_refs,
        } = request;
        let turn_id = turn_id.0;
        let services = app.services();
        // First, before anything slow: from here on a stop has somewhere to land.
        let pending = services.acp.begin_send(&conversation_id);
        let parsed = meridian_core::workspace::reference::parse_message_references(&message);
        let references =
            meridian_core::workspace::reference::reconcile_references(context_refs.0.unwrap_or_default(), parsed)?;
        let context = if references.is_empty() {
            Vec::new()
        } else {
            let cwd = meridian_core::db::sea::ops::acp_session::get(&services.db, &conversation_id)
                .await
                .map_err(|e| e.to_string())?
                .map(|row| row.cwd)
                .ok_or_else(|| "this conversation has no ACP working directory".to_string())?;
            let file_access = meridian_core::agent::build_file_access(&services.db).await?;
            let tool_context = meridian_core::tools::ToolContext {
                working_directory: Some(cwd),
                shell: meridian_core::tools::ShellType::default_for_platform(),
                file_access,
                project_id: None,
                conversation_id: Some(conversation_id.clone()),
                turn_id: turn_id.clone(),
                assistant_id: None,
                db: Some(services.db.clone()),
                sandbox_policy: meridian_core::sandbox::CommandSandbox::UNCONFINED,
                #[cfg(not(target_os = "android"))]
                background: None,
                tool_secrets: Default::default(),
                cancel: tokio_util::sync::CancellationToken::new(),
                journal: None,
            };
            let counter = meridian_core::agent::TokenCounter::new(meridian_core::agent::TokenizerKind::Cl100kBase);
            meridian_core::workspace::reference::prepare_references(&tool_context, &references, &counter, None).await?
        };
        // Dragged-in conversations, through the same freeze the native turn uses,
        // against what the workspace references left of the same budget.
        let conv_refs = conversation_refs.0.unwrap_or_default();
        let context = if conv_refs.is_empty() {
            context
        } else {
            let mut context = context;
            let spent: usize = context.iter().map(|item| item.token_count.max(0) as usize).sum();
            let budget_left = meridian_core::workspace::reference::turn_context_token_limit(None).saturating_sub(spent);
            let frozen = meridian_core::agent::conversation_excerpt::freeze_conversation_refs(
                &services.db,
                &conversation_id,
                &conv_refs,
                budget_left,
            )
            .await?;
            context.extend(frozen);
            context
        };
        // Reopens a conversation whose adapter died with the last run of the app.
        let session = acp::reopen_session(&services, &conversation_id).await?;
        session
            .prompt_with_context(&services, &message, turn_id, context, pending.token())
            .await
    })
    .await
}

/// Every session known to the selected ACP agent on this machine, with the ones
/// a conversation here already follows marked.
#[cfg(not(target_os = "android"))]
#[tauri::command]
pub async fn list_acp_sessions(
    app: tauri::AppHandle,
    request: AcpSessionListRequest,
) -> Result<AcpDiscoveredSessionListResponse, String> {
    let services = app.services();
    Box::pin(async move {
        let cwd = request
            .cwd
            .0
            .map(|cwd| cwd.trim().to_string())
            .filter(|cwd| !cwd.is_empty());
        acp::import::discover(&services, request.agent_id.0.as_deref(), cwd.as_deref())
            .await
            .map(|sessions| sessions.into_iter().map(Into::into).collect())
    })
    .await
}

/// Take a session over and give it a conversation here.
#[cfg(not(target_os = "android"))]
#[tauri::command]
pub async fn import_acp_session(
    app: tauri::AppHandle,
    request: AcpImportSessionRequest,
) -> Result<AcpImportSessionResponse, String> {
    let session = request.into();
    let services = app.services();
    Box::pin(acp::import::import(&services, &session)).await.map(Into::into)
}

/// Point an existing conversation at a session on disk.
#[cfg(not(target_os = "android"))]
#[tauri::command]
pub async fn attach_acp_session(app: tauri::AppHandle, request: AcpSessionAttachRequest) -> Result<(), String> {
    let services = app.services();
    Box::pin(acp::import::attach(
        &services,
        &request.conversation_id,
        &request.session_id,
        &request.cwd,
    ))
    .await
}

/// Which agent session a conversation follows, and where it works.
#[cfg(not(target_os = "android"))]
#[tauri::command]
pub async fn get_acp_session(
    app: tauri::AppHandle,
    request: AcpSessionReadRequest,
) -> Result<Option<AcpConversationSessionInfoResponse>, String> {
    let services = app.services();
    meridian_core::db::sea::ops::acp_session::get(&services.db, &request.conversation_id)
        .await
        .map(|row| {
            row.map(|row| AcpConversationSessionInfoResponse {
                agent_id: row.agent_id,
                cwd: row.cwd,
                acp_session_id: row.acp_session_id,
            })
        })
        .map_err(|e| e.to_string())
}

#[cfg(not(target_os = "android"))]
#[derive(serde::Serialize)]
pub struct AcpConversationSessionInfoResponse {
    pub agent_id: String,
    pub cwd: String,
    /// `None` is a state rather than a gap: a conversation from before the
    /// table, or one whose adapter came up and never opened a session.
    pub acp_session_id: Option<String>,
}

/// Stop the turn in flight, leaving the session open.
#[cfg(not(target_os = "android"))]
#[tauri::command]
pub async fn stop_acp_turn(app: tauri::AppHandle, request: AcpTurnStopRequest) -> Result<(), String> {
    let services = app.services();
    Box::pin(services.acp.stop(&request.conversation_id)).await;
    Ok(())
}

/// End the session and the process behind it. The conversation stays.
#[cfg(not(target_os = "android"))]
#[tauri::command]
pub async fn close_acp_session(app: tauri::AppHandle, request: AcpSessionCloseRequest) -> Result<(), String> {
    let services = app.services();
    Box::pin(services.acp.close(&request.conversation_id)).await;
    Ok(())
}

/// Which conversations have a live adapter behind them right now.
#[cfg(not(target_os = "android"))]
#[tauri::command]
pub async fn list_live_acp_sessions(app: tauri::AppHandle) -> Result<AcpLiveConversationIdsResponse, String> {
    Ok(app.services().acp.live_conversations())
}

/// The knobs the agent exposes for this session: model, mode, effort, and
/// whatever else it invents.
#[cfg(not(target_os = "android"))]
#[tauri::command]
pub async fn get_acp_session_config(
    app: tauri::AppHandle,
    request: AcpSessionConfigReadRequest,
) -> Result<AcpConfigOptionListResponse, String> {
    Ok(app
        .services()
        .acp
        .get(&request.conversation_id)
        .map(|session| session.config_options())
        .unwrap_or_default()
        .into_iter()
        .map(Into::into)
        .collect())
}

/// Change one of them, and hand back the whole set as it now stands.
#[cfg(not(target_os = "android"))]
#[tauri::command]
pub async fn set_acp_session_config(
    app: tauri::AppHandle,
    request: AcpSessionConfigUpdateRequest,
) -> Result<AcpConfigOptionListResponse, String> {
    let session = app
        .services()
        .acp
        .get(&request.conversation_id)
        .ok_or("this conversation has no running ACP session")?;
    session
        .set_config_option(&request.config_id, request.value)
        .await
        .map(|options| options.into_iter().map(Into::into).collect())
}

#[cfg(not(target_os = "android"))]
async fn list_acp_agents_with_services(
    services: &meridian_core::services::Services,
) -> Result<AcpAgentListResponse, String> {
    AcpAgentProfile::load_all(&services.db, &services.secrets)
        .await
        .map(|profiles| profiles.into_iter().map(Into::into).collect())
}

/// All configured ACP agents (built-in presets + user-defined profiles).
#[cfg(not(target_os = "android"))]
#[tauri::command]
pub async fn list_acp_agents(app: tauri::AppHandle) -> Result<AcpAgentListResponse, String> {
    let services = app.services();
    list_acp_agents_with_services(&services).await
}

#[cfg(not(target_os = "android"))]
async fn create_acp_agent_with_services(
    services: &meridian_core::services::Services,
    request: AcpAgentCreateRequest,
) -> Result<AcpAgentInfoResponse, String> {
    let name = request.name.trim();
    if name.is_empty() {
        return Err("agent name cannot be empty".into());
    }
    let command = request.command.trim();
    if command.is_empty() {
        return Err("agent command cannot be empty".into());
    }
    validate_env_map(&request.env)?;
    let registry_id = request
        .registry_id
        .0
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    let id = uuid::Uuid::new_v4().to_string();
    let env = request.env;
    let row = services
        .db
        .write(async |tx| {
            acp_agent_ops::insert(
                tx,
                acp_agent_ops::AcpAgentInsert {
                    id: &id,
                    name,
                    builtin_kind: None,
                    command,
                    args: request.args.clone(),
                    env: BTreeMap::new(),
                    registry_id: registry_id.as_deref(),
                    enabled: request.enabled,
                    is_default: request.is_default,
                    now: now_ms(),
                },
            )
            .await
        })
        .await
        .map_err(|e| format!("failed to create ACP agent: {e}"))?;
    if !env.is_empty()
        && let Err(err) = acp::save_agent_env(&services.secrets, &id, &env).await
    {
        let _ = services.db.write(async |tx| acp_agent_ops::delete(tx, &id).await).await;
        let _ = acp::delete_agent_env(&services.secrets, &id).await;
        return Err(err);
    }
    let mut profile = AcpAgentProfile::from(row);
    profile.env = env;
    Ok(profile.into())
}

/// Create a custom ACP agent profile. `local` because it registers a command
/// this machine will execute.
#[cfg(not(target_os = "android"))]
#[tauri::command]
pub async fn create_acp_agent(
    app: tauri::AppHandle,
    request: AcpAgentCreateRequest,
) -> Result<AcpAgentInfoResponse, String> {
    let services = app.services();
    Box::pin(create_acp_agent_with_services(&services, request)).await
}

#[cfg(not(target_os = "android"))]
async fn update_acp_agent_with_services(
    services: &meridian_core::services::Services,
    request: AcpAgentUpdateRequest,
) -> Result<AcpAgentInfoResponse, String> {
    let name = match request.name {
        Some(ref raw) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return Err("agent name cannot be empty".into());
            }
            Some(trimmed.to_string())
        }
        None => None,
    };
    let command = match request.command {
        Some(ref raw) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return Err("agent command cannot be empty".into());
            }
            Some(trimmed.to_string())
        }
        None => None,
    };
    if let Some(ref env) = request.env {
        validate_env_map(env)?;
    }
    let registry_id = request
        .registry_id
        .map(|opt| opt.map(|v| v.trim().to_string()).filter(|v| !v.is_empty()));

    let prior_env = if let Some(ref env) = request.env {
        // pool-read-before-write: fail fast before off-tx SecretsManager I/O so we never hold a SQLite
        // write lock across keyring/vault access; a subsequent DB failure rolls the secret back.
        let exists = acp_agent_ops::get(&services.db, &request.id)
            .await
            .map_err(|e| format!("failed to read ACP agent `{}`: {e}", request.id))?;
        if exists.is_none() {
            return Err(format!("ACP agent `{}` not found", request.id));
        }
        let previous = acp::load_agent_env(&services.secrets, &request.id).await?;
        acp::save_agent_env(&services.secrets, &request.id, env).await?;
        Some(previous)
    } else {
        None
    };

    let row = match services
        .db
        .write(async |tx| {
            acp_agent_ops::update(
                tx,
                &request.id,
                acp_agent_ops::AcpAgentChangeset {
                    name: name.as_deref(),
                    command: command.as_deref(),
                    args: request.args.clone(),
                    // Always keep SQLite plaintext column empty.
                    env: Some(BTreeMap::new()),
                    registry_id: registry_id.as_ref().map(|opt| opt.as_deref()),
                    enabled: request.enabled,
                    is_default: request.is_default,
                    sort_order: request.sort_order,
                    now: now_ms(),
                },
            )
            .await
        })
        .await
    {
        Ok(Some(row)) => row,
        Ok(None) => {
            if let Some(previous) = prior_env {
                let _ = acp::save_agent_env(&services.secrets, &request.id, &previous).await;
            }
            return Err(format!("ACP agent `{}` not found", request.id));
        }
        Err(err) => {
            if let Some(previous) = prior_env {
                let _ = acp::save_agent_env(&services.secrets, &request.id, &previous).await;
            }
            return Err(format!("failed to update ACP agent: {err}"));
        }
    };
    let env = match request.env {
        Some(env) => env,
        None => acp::load_agent_env(&services.secrets, &row.id).await?,
    };
    let mut profile = AcpAgentProfile::from(row);
    profile.env = env;
    Ok(profile.into())
}

/// Update an ACP agent profile (built-in or custom). `local` because it edits
/// the command/arguments/environment executed on this machine.
#[cfg(not(target_os = "android"))]
#[tauri::command]
pub async fn update_acp_agent(
    app: tauri::AppHandle,
    request: AcpAgentUpdateRequest,
) -> Result<AcpAgentInfoResponse, String> {
    let services = app.services();
    Box::pin(update_acp_agent_with_services(&services, request)).await
}

#[cfg(not(target_os = "android"))]
async fn delete_acp_agent_with_services(
    services: &meridian_core::services::Services,
    request: AcpAgentDeleteRequest,
) -> Result<(), String> {
    services
        .db
        .write(async |tx| {
            let Some(existing) = acp_agent_ops::get(tx, &request.id).await? else {
                return Ok::<_, meridian_core::db::sea::DbErr>(Err(format!("ACP agent `{}` not found", request.id)));
            };
            if existing.builtin_kind.is_some() {
                return Ok(Err(format!("built-in ACP agent `{}` cannot be deleted", existing.name)));
            }
            let session_count = acp_agent_ops::count_sessions_for_agent(tx, &request.id).await?;
            if session_count > 0 {
                return Ok(Err(format!(
                    "ACP agent `{}` is still used by {session_count} conversation(s); delete those conversations first",
                    existing.name
                )));
            }
            acp_agent_ops::delete(tx, &request.id).await?;
            Ok(Ok(()))
        })
        .await
        .map_err(|e| format!("failed to delete ACP agent: {e}"))??;
    acp::delete_agent_env(&services.secrets, &request.id).await
}

/// Delete a custom ACP agent profile. Built-in presets and agents referenced by
/// existing conversations cannot be deleted.
#[cfg(not(target_os = "android"))]
#[tauri::command]
pub async fn delete_acp_agent(app: tauri::AppHandle, request: AcpAgentDeleteRequest) -> Result<(), String> {
    let services = app.services();
    Box::pin(delete_acp_agent_with_services(&services, request)).await
}

/// Start an ACP agent, run `initialize`, report its capabilities & auth methods,
/// and shut it down cleanly.
#[cfg(not(target_os = "android"))]
#[tauri::command]
pub async fn test_acp_agent(app: tauri::AppHandle, request: AcpAgentTestRequest) -> Result<AcpCheckResponse, String> {
    let services = app.services();
    Box::pin(async move {
        let profile = AcpAgentProfile::load_by_id(&services.db, &services.secrets, &request.id).await?;
        match acp::auth::probe_agent(&profile).await {
            Ok(report) => Ok(AcpCheckResponse {
                ok: true,
                agent: report.agent,
                protocol_version: Some(report.protocol_version),
                load_session: report.load_session,
                resume_session: report.resume_session,
                list_sessions: report.list_sessions,
                close_session: report.close_session,
                http_mcp: report.http_mcp,
                supports_logout: report.supports_logout,
                supports_terminal_auth: report.supports_terminal_auth,
                supports_auto_review: report.supports_auto_review,
                auth_methods: report.auth_methods.into_iter().map(Into::into).collect(),
                error: None,
            }),
            Err(e) => Ok(AcpCheckResponse {
                ok: false,
                agent: None,
                protocol_version: None,
                load_session: false,
                resume_session: false,
                list_sessions: false,
                close_session: false,
                http_mcp: false,
                supports_logout: false,
                supports_terminal_auth: false,
                supports_auto_review: false,
                auth_methods: Vec::new(),
                error: Some(e),
            }),
        }
    })
    .await
}

/// Run protocol-driven ACP v1 `authenticate` for a `type: "agent"` auth method.
#[cfg(not(target_os = "android"))]
#[tauri::command]
pub async fn start_acp_auth(app: tauri::AppHandle, request: AcpAuthStartRequest) -> Result<(), String> {
    let services = app.services();
    Box::pin(async move {
        let profile = AcpAgentProfile::load_by_id(&services.db, &services.secrets, &request.agent_id).await?;
        acp::auth::authenticate_agent(&profile, &request.method_id).await
    })
    .await
}

/// Run protocol-driven ACP v1 `logout` when advertised by the agent.
#[cfg(not(target_os = "android"))]
#[tauri::command]
pub async fn disconnect_acp_auth(app: tauri::AppHandle, request: AcpAuthDisconnectRequest) -> Result<(), String> {
    let services = app.services();
    Box::pin(async move {
        let profile = AcpAgentProfile::load_by_id(&services.db, &services.secrets, &request.agent_id).await?;
        acp::auth::logout_agent(&profile).await
    })
    .await
}

/// Start an interactive PTY login for an agent-advertised `type: "terminal"`
/// ACP v1 authentication method.
#[cfg(not(target_os = "android"))]
#[tauri::command]
pub async fn start_acp_terminal_auth(
    app: tauri::AppHandle,
    request: AcpTerminalAuthStartRequest,
) -> Result<AcpTerminalAuthStartResponse, String> {
    let services = app.services();
    Box::pin(async move {
        let profile = AcpAgentProfile::load_by_id(&services.db, &services.secrets, &request.agent_id).await?;
        let (method_args, method_env) = acp::auth::resolve_terminal_auth_method(&profile, &request.method_id).await?;
        let auth_session_id = services.acp.terminal_auth.start(
            services.events.clone(),
            &profile,
            &method_args,
            &method_env,
            request.confirm_sensitive_env,
            Some(request.cols),
            Some(request.rows),
        )?;
        let mut combined_args = profile.args.clone();
        combined_args.extend(method_args);
        let mut env_keys: Vec<String> = profile.env.keys().chain(method_env.keys()).cloned().collect();
        env_keys.sort();
        env_keys.dedup();
        Ok(AcpTerminalAuthStartResponse {
            auth_session_id,
            program: profile.command,
            args: combined_args,
            env_keys,
        })
    })
    .await
}

/// Deliver keystrokes or pasted characters to an active ACP terminal login PTY.
#[cfg(not(target_os = "android"))]
#[tauri::command]
pub async fn send_acp_terminal_input(
    app: tauri::AppHandle,
    request: AcpTerminalInputSendRequest,
) -> Result<(), String> {
    app.services()
        .acp
        .terminal_auth
        .write_input(&request.auth_session_id, &request.data)
}

/// Resize an active ACP terminal login PTY to match the xterm viewport.
#[cfg(not(target_os = "android"))]
#[tauri::command]
pub async fn set_acp_terminal_size(app: tauri::AppHandle, request: AcpTerminalSizeUpdateRequest) -> Result<(), String> {
    app.services()
        .acp
        .terminal_auth
        .resize(&request.auth_session_id, request.cols, request.rows)
}

/// Terminate an active ACP terminal login PTY.
#[cfg(not(target_os = "android"))]
#[tauri::command]
pub async fn stop_acp_terminal_auth(app: tauri::AppHandle, request: AcpTerminalAuthStopRequest) -> Result<(), String> {
    app.services().acp.terminal_auth.stop(&request.auth_session_id);
    Ok(())
}

#[cfg(test)]
mod config_dto_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn acp_agent_crud_requests_are_closed_complete_objects() {
        let create_ok = json!({
            "name": "Codex",
            "command": "npx",
            "args": ["-y", "@agentclientprotocol/codex-acp"],
            "env": {},
            "registry_id": null,
            "enabled": true,
            "is_default": false
        });
        assert!(serde_json::from_value::<AcpAgentCreateRequest>(create_ok).is_ok());

        let create_missing_nullable = json!({
            "name": "Codex",
            "command": "npx",
            "args": [],
            "env": {},
            "enabled": true,
            "is_default": false
        });
        assert!(serde_json::from_value::<AcpAgentCreateRequest>(create_missing_nullable).is_err());

        let create_unknown = json!({
            "name": "Codex",
            "command": "npx",
            "args": [],
            "env": {},
            "registry_id": null,
            "enabled": true,
            "is_default": false,
            "shell": true
        });
        assert!(serde_json::from_value::<AcpAgentCreateRequest>(create_unknown).is_err());

        assert!(serde_json::from_value::<AcpAgentUpdateRequest>(json!({"id": "antigravity"})).is_ok());
        assert!(serde_json::from_value::<AcpAgentUpdateRequest>(json!({"id": "antigravity", "future": 1})).is_err());
        assert!(serde_json::from_value::<AcpAgentUpdateRequest>(json!({"name": "Only Name"})).is_err());
    }

    #[test]
    fn acp_auth_requests_are_closed_complete_objects() {
        assert!(
            serde_json::from_value::<AcpAuthStartRequest>(json!({
                "agent_id": "antigravity",
                "method_id": "oauth-personal"
            }))
            .is_ok()
        );
        assert!(
            serde_json::from_value::<AcpAuthStartRequest>(json!({
                "agent_id": "antigravity",
                "method_id": "oauth-personal",
                "extra": true
            }))
            .is_err()
        );
        assert!(
            serde_json::from_value::<AcpTerminalAuthStartRequest>(json!({
                "agent_id": "antigravity",
                "method_id": "terminal-login",
                "confirm_sensitive_env": false,
                "cols": 100,
                "rows": 28
            }))
            .is_ok()
        );
        assert!(
            serde_json::from_value::<AcpTerminalAuthStartRequest>(json!({
                "agent_id": "antigravity",
                "method_id": "terminal-login",
                "confirm_sensitive_env": false
            }))
            .is_err()
        );
    }

    #[test]
    fn acp_session_requests_are_closed_complete_objects() {
        assert!(
            serde_json::from_value::<AcpSessionOpenRequest>(json!({
                "cwd": "C:/work/project",
                "agent_id": null
            }))
            .is_ok()
        );
        assert!(
            serde_json::from_value::<AcpSessionOpenRequest>(json!({
                "cwd": "C:/work/project"
            }))
            .is_err()
        );
        assert!(
            serde_json::from_value::<AcpSessionOpenRequest>(json!({
                "cwd": "C:/work/project",
                "agent_id": null,
                "reuse": true
            }))
            .is_err()
        );

        let prompt = json!({
            "conversation_id": "conversation-1",
            "message": "inspect it",
            "turn_id": null,
            "context_refs": null,
            "conversation_refs": null
        });
        assert!(serde_json::from_value::<AcpPromptSendRequest>(prompt).is_ok());

        let list = json!({"agent_id": null, "cwd": null});
        assert!(serde_json::from_value::<AcpSessionListRequest>(list).is_ok());
        assert!(serde_json::from_value::<AcpSessionListRequest>(json!({"cwd": null})).is_err());
        assert!(
            serde_json::from_value::<AcpSessionListRequest>(json!({"agent_id": null, "cwd": null, "all": true}))
                .is_err()
        );

        let complete = json!({
            "agent_id": "antigravity",
            "session_id": "session-1",
            "cwd": "C:/work/project",
            "title": null,
            "updated_at": null
        });
        assert!(serde_json::from_value::<AcpImportSessionRequest>(complete).is_ok());
        assert!(
            serde_json::from_value::<AcpImportSessionRequest>(json!({
                "session_id": "session-1",
                "cwd": "C:/work/project",
                "title": null,
                "updated_at": null
            }))
            .is_err()
        );
    }

    #[test]
    fn acp_session_config_requests_are_closed_complete_objects() {
        assert!(
            serde_json::from_value::<AcpSessionConfigReadRequest>(json!({
                "conversation_id": "conversation-1"
            }))
            .is_ok()
        );
        assert!(
            serde_json::from_value::<AcpSessionConfigUpdateRequest>(json!({
                "conversation_id": "conversation-1",
                "config_id": "model",
                "value": "sonnet"
            }))
            .is_ok()
        );
    }

    #[test]
    fn acp_session_config_response_serializes_nullable_keys_as_null() {
        let response = AcpConfigOptionInfoResponse {
            id: "model".into(),
            name: "Model".into(),
            description: None,
            category: None,
            kind: None,
            current_value: None,
            options: vec![AcpConfigOptionValueInfoResponse {
                value: "sonnet".into(),
                name: "Sonnet".into(),
                description: None,
            }],
        };
        let value = serde_json::to_value(response).unwrap();

        assert_eq!(value["description"], serde_json::Value::Null);
        assert_eq!(value["category"], serde_json::Value::Null);
        assert_eq!(value["type"], serde_json::Value::Null);
        assert_eq!(value["current_value"], serde_json::Value::Null);
        assert_eq!(value["options"][0]["description"], serde_json::Value::Null);
    }

    #[test]
    fn env_validator_rejects_meridian_prefix() {
        let mut bad = BTreeMap::new();
        bad.insert("MERIDIAN_ACP_HOSTED".into(), "0".into());
        assert!(validate_env_map(&bad).is_err());

        let mut ok = BTreeMap::new();
        ok.insert("RUST_LOG".into(), "info".into());
        assert!(validate_env_map(&ok).is_ok());
    }

    #[cfg(not(target_os = "android"))]
    #[tokio::test]
    async fn acp_agent_crud_keeps_sqlite_env_empty_and_hydrates_from_secrets() {
        let dir = tempfile::tempdir().unwrap();
        let services = meridian_core::services::bare_services(dir.path()).await;

        let created = create_acp_agent_with_services(
            &services,
            serde_json::from_value(json!({
                "name": "Custom Agent",
                "command": "demo-acp",
                "args": ["--stdio"],
                "env": { "AGENT_SECRET": "sk-acp-1" },
                "registry_id": null,
                "enabled": true,
                "is_default": false
            }))
            .unwrap(),
        )
        .await
        .unwrap();
        assert_eq!(
            created.env,
            BTreeMap::from([("AGENT_SECRET".into(), "sk-acp-1".into())])
        );

        // SQLite column must remain empty {}.
        let raw = acp_agent_ops::get(&services.db, &created.id).await.unwrap().unwrap();
        assert!(raw.env_json.0.is_empty(), "SQLite env_json must stay empty");

        // Partial update without `env` keeps the encrypted secret hydrated.
        let renamed = update_acp_agent_with_services(
            &services,
            serde_json::from_value(json!({
                "id": created.id,
                "name": "Renamed Agent"
            }))
            .unwrap(),
        )
        .await
        .unwrap();
        assert_eq!(renamed.name, "Renamed Agent");
        assert_eq!(renamed.env, created.env);

        // Explicit `env` update writes to SecretsManager and leaves SQLite empty.
        let rotated = update_acp_agent_with_services(
            &services,
            serde_json::from_value(json!({
                "id": created.id,
                "env": { "AGENT_SECRET": "sk-acp-2" }
            }))
            .unwrap(),
        )
        .await
        .unwrap();
        assert_eq!(
            rotated.env,
            BTreeMap::from([("AGENT_SECRET".into(), "sk-acp-2".into())])
        );
        assert!(
            acp_agent_ops::get(&services.db, &created.id)
                .await
                .unwrap()
                .unwrap()
                .env_json
                .0
                .is_empty()
        );

        let all = list_acp_agents_with_services(&services).await.unwrap();
        let found = all.iter().find(|a| a.id == created.id).unwrap();
        assert_eq!(found.env, rotated.env);

        // Deleting removes both DB row and encrypted secret.
        delete_acp_agent_with_services(&services, AcpAgentDeleteRequest { id: created.id.clone() })
            .await
            .unwrap();
        assert_eq!(
            services
                .secrets
                .get(
                    &meridian_core::secrets::SecretScope::Global,
                    &acp::agent_env_secret_name(&created.id)
                )
                .await
                .unwrap(),
            None
        );
    }
}
