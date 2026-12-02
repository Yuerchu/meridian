//! Platform-neutral IPC commands for remote hosted agent adapters.
//!
//! Every command routes through `services.remote_agents` (`RemoteAgentRegistry`)
//! by `adapter_kind`, keeping the shell decoupled from any concrete vendor
//! adapter (such as `meridian-foxline`).

use crate::ServicesExt;
use crate::commands::model_config::RequiredNullable;
use meridian_core::db::sea::ops::remote_agent_session as session_ops;
use meridian_core::remote_agent::{
    OpenRemoteSessionInput, OpenedRemoteSession, ReconcileReport, RemoteAccountInfo, RemoteAgentDescriptor,
    RemoteAgentListQuery, RemoteAgentPage, RemoteAgentSummary, RemoteAuthChallenge, RemoteAuthKind, RemoteAuthState,
    RemoteAuthStatus, RemoteSessionListQuery, RemoteSessionPage, RemoteSessionSummary,
};

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RemoteAgentAdapterRequest {
    pub adapter_kind: String,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RemoteAgentListRequest {
    pub adapter_kind: String,
    pub search: RequiredNullable<String>,
    pub offset: u64,
    pub limit: u64,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RemoteAgentSessionListRequest {
    pub adapter_kind: String,
    pub offset: u64,
    pub limit: u64,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RemoteAgentSessionOpenRequest {
    pub adapter_kind: String,
    pub cwd: String,
    pub remote_session_id: RequiredNullable<String>,
    pub remote_agent_id: RequiredNullable<String>,
    pub title: RequiredNullable<String>,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RemoteAgentSessionReadRequest {
    pub conversation_id: String,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RemoteAgentHistoryFetchRequest {
    pub conversation_id: String,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RemoteAgentPromptSendRequest {
    pub conversation_id: String,
    pub message: String,
    pub turn_id: RequiredNullable<String>,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RemoteAgentTurnStopRequest {
    pub conversation_id: String,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RemoteAgentSessionCloseRequest {
    pub conversation_id: String,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct RemoteAgentDescriptorInfoResponse {
    pub id: String,
    pub display_name: String,
    pub auth_kind: RemoteAuthKind,
    pub base_url: Option<String>,
}

impl From<RemoteAgentDescriptor> for RemoteAgentDescriptorInfoResponse {
    fn from(d: RemoteAgentDescriptor) -> Self {
        Self {
            id: d.id,
            display_name: d.display_name,
            auth_kind: d.auth_kind,
            base_url: d.base_url,
        }
    }
}

pub type RemoteAgentDescriptorListResponse = Vec<RemoteAgentDescriptorInfoResponse>;
pub type RemoteLiveConversationIdsResponse = Vec<String>;

#[derive(Debug, Clone, serde::Serialize)]
pub struct RemoteAccountInfoResponse {
    pub account_id: String,
    pub display_name: String,
    pub avatar_url: Option<String>,
}

impl From<RemoteAccountInfo> for RemoteAccountInfoResponse {
    fn from(a: RemoteAccountInfo) -> Self {
        Self {
            account_id: a.account_id,
            display_name: a.display_name,
            avatar_url: a.avatar_url,
        }
    }
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct RemoteAuthChallengeResponse {
    pub user_code: String,
    pub verification_uri: String,
    pub verification_uri_complete: String,
    pub expires_in: u64,
    pub interval: u64,
}

impl From<RemoteAuthChallenge> for RemoteAuthChallengeResponse {
    fn from(c: RemoteAuthChallenge) -> Self {
        Self {
            user_code: c.user_code,
            verification_uri: c.verification_uri,
            verification_uri_complete: c.verification_uri_complete,
            expires_in: c.expires_in,
            interval: c.interval,
        }
    }
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct RemoteAuthStatusResponse {
    pub adapter_kind: String,
    pub state: RemoteAuthState,
    pub account: Option<RemoteAccountInfoResponse>,
    pub active_challenge: Option<RemoteAuthChallengeResponse>,
    pub detail: Option<String>,
}

impl From<RemoteAuthStatus> for RemoteAuthStatusResponse {
    fn from(s: RemoteAuthStatus) -> Self {
        Self {
            adapter_kind: s.adapter_kind,
            state: s.state,
            account: s.account.map(Into::into),
            active_challenge: s.active_challenge.map(Into::into),
            detail: s.detail,
        }
    }
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct RemoteAgentSummaryResponse {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
    pub avatar_url: Option<String>,
    pub model_name: Option<String>,
}

impl From<RemoteAgentSummary> for RemoteAgentSummaryResponse {
    fn from(a: RemoteAgentSummary) -> Self {
        Self {
            id: a.id,
            name: a.name,
            description: a.description,
            avatar_url: a.avatar_url,
            model_name: a.model_name,
        }
    }
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct RemoteAgentPageResponse {
    pub items: Vec<RemoteAgentSummaryResponse>,
    pub total: u64,
}

impl From<RemoteAgentPage> for RemoteAgentPageResponse {
    fn from(p: RemoteAgentPage) -> Self {
        Self {
            items: p.items.into_iter().map(Into::into).collect(),
            total: p.total,
        }
    }
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct RemoteSessionSummaryResponse {
    pub remote_session_id: String,
    pub title: String,
    pub remote_agent_id: String,
    pub remote_agent_name: String,
    pub message_count: i64,
    pub updated_at_ms: i64,
}

impl From<RemoteSessionSummary> for RemoteSessionSummaryResponse {
    fn from(s: RemoteSessionSummary) -> Self {
        Self {
            remote_session_id: s.remote_session_id,
            title: s.title,
            remote_agent_id: s.remote_agent_id,
            remote_agent_name: s.remote_agent_name,
            message_count: s.message_count,
            updated_at_ms: s.updated_at_ms,
        }
    }
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct RemoteSessionPageResponse {
    pub items: Vec<RemoteSessionSummaryResponse>,
    pub total: u64,
}

impl From<RemoteSessionPage> for RemoteSessionPageResponse {
    fn from(p: RemoteSessionPage) -> Self {
        Self {
            items: p.items.into_iter().map(Into::into).collect(),
            total: p.total,
        }
    }
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct RemoteReconcileReportResponse {
    pub conversation_id: String,
    pub added_messages: u64,
    pub updated_messages: u64,
    pub total_remote_messages: i64,
    pub pending_client_tool_calls: usize,
    pub pending_server_confirmations: usize,
    pub pending_user_inputs: usize,
}

impl From<ReconcileReport> for RemoteReconcileReportResponse {
    fn from(r: ReconcileReport) -> Self {
        Self {
            conversation_id: r.conversation_id,
            added_messages: r.added_messages,
            updated_messages: r.updated_messages,
            total_remote_messages: r.total_remote_messages,
            pending_client_tool_calls: r.pending_client_tool_calls,
            pending_server_confirmations: r.pending_server_confirmations,
            pending_user_inputs: r.pending_user_inputs,
        }
    }
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct RemoteSessionOpenResponse {
    pub conversation_id: String,
    pub adapter_kind: String,
    pub remote_session_id: String,
    pub remote_agent_id: String,
    pub remote_agent_name: String,
    pub cwd: String,
    pub reconcile: RemoteReconcileReportResponse,
}

impl From<OpenedRemoteSession> for RemoteSessionOpenResponse {
    fn from(o: OpenedRemoteSession) -> Self {
        Self {
            conversation_id: o.conversation_id,
            adapter_kind: o.adapter_kind,
            remote_session_id: o.remote_session_id,
            remote_agent_id: o.remote_agent_id,
            remote_agent_name: o.remote_agent_name,
            cwd: o.cwd,
            reconcile: o.reconcile.into(),
        }
    }
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct RemoteSessionInfoResponse {
    pub conversation_id: String,
    pub adapter_kind: String,
    pub remote_session_id: String,
    pub remote_agent_id: String,
    pub remote_agent_name: String,
    pub cwd: String,
    pub last_synced_seq: Option<i64>,
    pub last_synced_message_count: i64,
    pub is_live: bool,
}

#[tauri::command]
pub fn list_remote_agent_adapters(app: tauri::AppHandle) -> Result<RemoteAgentDescriptorListResponse, String> {
    let services = app.services();
    Ok(services
        .remote_agents
        .list_descriptors()
        .into_iter()
        .map(Into::into)
        .collect())
}

#[tauri::command]
pub async fn start_remote_agent_auth(
    app: tauri::AppHandle,
    request: RemoteAgentAdapterRequest,
) -> Result<RemoteAuthChallengeResponse, String> {
    Box::pin(async move {
        let services = app.services();
        let adapter = services.remote_agents.adapter(&request.adapter_kind)?;
        let challenge = adapter.start_auth(&services).await?;
        Ok(challenge.into())
    })
    .await
}

#[tauri::command]
pub async fn cancel_remote_agent_auth(app: tauri::AppHandle, request: RemoteAgentAdapterRequest) -> Result<(), String> {
    Box::pin(async move {
        let services = app.services();
        let adapter = services.remote_agents.adapter(&request.adapter_kind)?;
        adapter.cancel_auth().await
    })
    .await
}

#[tauri::command]
pub async fn get_remote_agent_auth_status(
    app: tauri::AppHandle,
    request: RemoteAgentAdapterRequest,
) -> Result<RemoteAuthStatusResponse, String> {
    Box::pin(async move {
        let services = app.services();
        let adapter = services.remote_agents.adapter(&request.adapter_kind)?;
        let status = adapter.auth_status(&services).await?;
        Ok(status.into())
    })
    .await
}

#[tauri::command]
pub async fn disconnect_remote_agent_auth(
    app: tauri::AppHandle,
    request: RemoteAgentAdapterRequest,
) -> Result<(), String> {
    Box::pin(async move {
        let services = app.services();
        services
            .remote_agents
            .close_all_for_adapter(&request.adapter_kind)
            .await;
        let adapter = services.remote_agents.adapter(&request.adapter_kind)?;
        adapter.disconnect(&services).await
    })
    .await
}

#[tauri::command]
pub async fn list_remote_agents(
    app: tauri::AppHandle,
    request: RemoteAgentListRequest,
) -> Result<RemoteAgentPageResponse, String> {
    Box::pin(async move {
        let services = app.services();
        let adapter = services.remote_agents.adapter(&request.adapter_kind)?;
        let page = adapter
            .list_agents(
                &services,
                RemoteAgentListQuery {
                    search: request.search.0,
                    offset: request.offset,
                    limit: request.limit,
                },
            )
            .await?;
        Ok(page.into())
    })
    .await
}

#[tauri::command]
pub async fn list_remote_agent_sessions(
    app: tauri::AppHandle,
    request: RemoteAgentSessionListRequest,
) -> Result<RemoteSessionPageResponse, String> {
    Box::pin(async move {
        let services = app.services();
        let adapter = services.remote_agents.adapter(&request.adapter_kind)?;
        let page = adapter
            .list_sessions(
                &services,
                RemoteSessionListQuery {
                    offset: request.offset,
                    limit: request.limit,
                },
            )
            .await?;
        Ok(page.into())
    })
    .await
}

#[tauri::command]
pub async fn open_remote_agent_session(
    app: tauri::AppHandle,
    request: RemoteAgentSessionOpenRequest,
) -> Result<RemoteSessionOpenResponse, String> {
    Box::pin(async move {
        let cwd = request.cwd.trim();
        if cwd.is_empty() {
            return Err("choose a local workspace folder for the remote session".into());
        }
        if !std::path::Path::new(cwd).is_dir() {
            return Err(format!("`{cwd}` is not a folder"));
        }
        let services = app.services();
        let opened = services
            .remote_agents
            .open_session(
                &services,
                OpenRemoteSessionInput {
                    adapter_kind: request.adapter_kind,
                    remote_session_id: request.remote_session_id.0,
                    remote_agent_id: request.remote_agent_id.0,
                    title: request.title.0,
                    cwd: cwd.to_owned(),
                },
            )
            .await?;
        Ok(opened.into())
    })
    .await
}

#[tauri::command]
pub async fn get_remote_agent_session(
    app: tauri::AppHandle,
    request: RemoteAgentSessionReadRequest,
) -> Result<Option<RemoteSessionInfoResponse>, String> {
    Box::pin(async move {
        let services = app.services();
        let row = session_ops::get(&services.db, &request.conversation_id)
            .await
            .map_err(|e| e.to_string())?;
        let Some(row) = row else {
            return Ok(None);
        };
        let is_live = services
            .remote_agents
            .live_conversations()
            .iter()
            .any(|id| id == &row.conversation_id);
        Ok(Some(RemoteSessionInfoResponse {
            conversation_id: row.conversation_id,
            adapter_kind: row.adapter_kind,
            remote_session_id: row.remote_session_id,
            remote_agent_id: row.remote_agent_id,
            remote_agent_name: row.remote_agent_name,
            cwd: row.cwd,
            last_synced_seq: row.last_synced_sequence,
            last_synced_message_count: row.last_synced_message_count,
            is_live,
        }))
    })
    .await
}

#[tauri::command]
pub async fn fetch_remote_agent_history(
    app: tauri::AppHandle,
    request: RemoteAgentHistoryFetchRequest,
) -> Result<RemoteReconcileReportResponse, String> {
    Box::pin(async move {
        let services = app.services();
        let report = services
            .remote_agents
            .fetch_history(&services, &request.conversation_id)
            .await?;
        Ok(report.into())
    })
    .await
}

#[tauri::command]
pub async fn send_remote_agent_prompt(
    app: tauri::AppHandle,
    request: RemoteAgentPromptSendRequest,
) -> Result<(), String> {
    Box::pin(async move {
        let services = app.services();
        services
            .remote_agents
            .send_prompt(&services, &request.conversation_id, &request.message, request.turn_id.0)
            .await
    })
    .await
}

#[tauri::command]
pub async fn stop_remote_agent_turn(app: tauri::AppHandle, request: RemoteAgentTurnStopRequest) -> Result<(), String> {
    Box::pin(async move {
        let services = app.services();
        services.remote_agents.stop_turn(&request.conversation_id).await;
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn close_remote_agent_session(
    app: tauri::AppHandle,
    request: RemoteAgentSessionCloseRequest,
) -> Result<(), String> {
    Box::pin(async move {
        let services = app.services();
        services.remote_agents.close_session(&request.conversation_id).await;
        Ok(())
    })
    .await
}

#[tauri::command]
pub fn list_live_remote_agent_sessions(app: tauri::AppHandle) -> Result<RemoteLiveConversationIdsResponse, String> {
    let services = app.services();
    Ok(services.remote_agents.live_conversations())
}
