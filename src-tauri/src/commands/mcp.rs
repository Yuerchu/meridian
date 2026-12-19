use std::collections::BTreeMap;

use crate::ServicesExt;
use crate::commands::entity_response::{McpServerInfoResponse, McpServerListResponse};
use crate::commands::model_config::RequiredNullable;
use meridian_core::db::entity::mcp_server;
use meridian_core::db::entity::mcp_server::{McpServerChangeset, McpTransport};
use meridian_core::db::sea::DbErr;
use meridian_core::db::sea::ops::mcp_server as mcp_server_ops;
use meridian_core::db::types::{Json, SqlBool};
use meridian_core::mcp;
use meridian_core::services::Services;
use meridian_core::util::{double_option, now_ms};

#[derive(Debug, Clone, Copy, serde::Serialize)]
pub struct McpResolvedToolPolicyInfoResponse {
    pub scope: meridian_core::agent::hooks::ToolScope,
    pub loading: meridian_core::agent::hooks::ToolLoading,
    pub approval: meridian_core::agent::hooks::ToolApprovalPolicy,
    pub needs_always_reapproval: bool,
}

impl From<mcp::policy::ResolvedMcpToolPolicy> for McpResolvedToolPolicyInfoResponse {
    fn from(value: mcp::policy::ResolvedMcpToolPolicy) -> Self {
        Self {
            scope: value.scope,
            loading: value.loading,
            approval: value.approval,
            needs_always_reapproval: value.needs_always_reapproval,
        }
    }
}

#[derive(Debug, Clone, Copy, serde::Serialize)]
pub struct McpDefaultPolicyInfoResponse {
    pub scope: meridian_core::agent::hooks::ToolScope,
    pub loading: meridian_core::agent::hooks::ToolLoading,
    pub approval: meridian_core::agent::hooks::ToolApprovalPolicy,
}

impl From<mcp::policy::McpToolPolicy> for McpDefaultPolicyInfoResponse {
    fn from(value: mcp::policy::McpToolPolicy) -> Self {
        Self {
            scope: value.scope,
            loading: value.loading,
            approval: value.approval,
        }
    }
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct McpServerToolInfoResponse {
    pub server_id: String,
    pub server_name: String,
    pub qualified_name: String,
    pub name: String,
    pub description: String,
    pub input_schema: serde_json::Value,
    pub enabled: bool,
    pub definition_tokens: usize,
    pub resolved_policy: McpResolvedToolPolicyInfoResponse,
}

fn tool_response(
    value: mcp::McpToolDef,
    enabled: bool,
    resolved_policy: mcp::policy::ResolvedMcpToolPolicy,
) -> McpServerToolInfoResponse {
    let definition_tokens = mcp::definition_tokens(&value.qualified_name, &value.description, &value.input_schema);
    McpServerToolInfoResponse {
        server_id: value.server_id,
        server_name: value.server_name,
        qualified_name: value.qualified_name,
        name: value.name,
        description: value.description,
        input_schema: value.input_schema,
        enabled,
        definition_tokens,
        resolved_policy: resolved_policy.into(),
    }
}

pub type McpServerToolListResponse = Vec<McpServerToolInfoResponse>;

#[derive(Debug, Clone, Copy, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum McpConnectionStateResponse {
    Disconnected,
    Connecting,
    Connected,
}

impl From<mcp::ConnectionState> for McpConnectionStateResponse {
    fn from(value: mcp::ConnectionState) -> Self {
        match value {
            mcp::ConnectionState::Disconnected => Self::Disconnected,
            mcp::ConnectionState::Connecting => Self::Connecting,
            mcp::ConnectionState::Connected => Self::Connected,
        }
    }
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct McpConnectionStatusInfoResponse {
    pub server_id: String,
    pub state: McpConnectionStateResponse,
    pub tool_count: usize,
}

impl From<mcp::McpConnectionStatus> for McpConnectionStatusInfoResponse {
    fn from(value: mcp::McpConnectionStatus) -> Self {
        Self {
            server_id: value.server_id,
            state: value.state.into(),
            tool_count: value.tool_count,
        }
    }
}

pub type McpConnectionStatusListResponse = Vec<McpConnectionStatusInfoResponse>;

#[derive(Debug, Clone, Copy, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum McpToolSource {
    Builtin,
    Mcp,
}

#[derive(Debug, Clone, Copy, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum McpToolScope {
    Any,
    Group,
    Private,
}

#[derive(Debug, Clone, serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct McpToolInfoResponse {
    pub name: String,
    pub description: String,
    pub source: McpToolSource,
    pub server_name: Option<String>,
    pub admin_only: Option<bool>,
    pub needs_approval: Option<bool>,
    pub scope: Option<McpToolScope>,
}

pub type McpToolListResponse = Vec<McpToolInfoResponse>;

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct McpServerCreateRequest {
    name: String,
    transport_type: McpTransport,
    command: RequiredNullable<String>,
    args: RequiredNullable<Vec<String>>,
    env: RequiredNullable<BTreeMap<String, String>>,
    url: RequiredNullable<String>,
    headers: RequiredNullable<BTreeMap<String, String>>,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct McpServerUpdateRequest {
    id: String,
    name: Option<String>,
    transport_type: Option<McpTransport>,
    #[serde(default, deserialize_with = "double_option")]
    command: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option")]
    args: Option<Option<Vec<String>>>,
    #[serde(default, deserialize_with = "double_option")]
    env: Option<Option<BTreeMap<String, String>>>,
    #[serde(default, deserialize_with = "double_option")]
    url: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option")]
    headers: Option<Option<BTreeMap<String, String>>>,
    is_enabled: Option<bool>,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct McpServerDeleteRequest {
    id: String,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct McpServerConnectRequest {
    id: String,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct McpServerDisconnectRequest {
    id: String,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct McpToolListRequest {
    server_id: RequiredNullable<String>,
}

async fn list_mcp_servers_with_services(services: &Services) -> Result<McpServerListResponse, String> {
    let rows = mcp_server_ops::list(&services.db).await.map_err(|e| e.to_string())?;
    let rows = mcp::credentials::hydrate_servers(&services.secrets, rows).await?;
    Ok(rows.into_iter().map(Into::into).collect())
}

#[tauri::command]
pub async fn list_mcp_servers(app: tauri::AppHandle) -> Result<McpServerListResponse, String> {
    let services = app.services();
    list_mcp_servers_with_services(&services).await
}

/// The longest server name whose tools can still be declared: every tool is
/// sent as `mcp__<server>__<tool>`, and a declaration is at most 64
/// characters (`agent::tool_names`), so a long server name leaves no room.
const MAX_MCP_SERVER_NAME: usize = 32;

/// Refuse a server name whose tools no provider would accept. Spaces and
/// punctuation are fine — they become `_` in the tool name — but a letter
/// outside ASCII survives into it, and every provider refuses that name, so
/// the turn would offer none of the server's tools. Refused here, where the
/// user can still pick another name, rather than at the turn, where the tools
/// would silently be missing.
fn validate_mcp_server_name(name: &str) -> Result<(), String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("MCP server name must not be empty".into());
    }
    if trimmed.chars().any(|c| c.is_alphanumeric() && !c.is_ascii()) {
        return Err(format!(
            "MCP server name `{trimmed}` contains letters outside ASCII; its tools could not be offered to any \
             provider. Use English letters, digits, spaces, `-` or `_`."
        ));
    }
    // The stored name, not the trimmed one: leading and trailing spaces become
    // `_` in the tool name and take room like anything else.
    if name.chars().count() > MAX_MCP_SERVER_NAME {
        return Err(format!(
            "MCP server name `{trimmed}` is longer than {MAX_MCP_SERVER_NAME} characters; its tool names would \
             not fit what providers accept."
        ));
    }
    Ok(())
}

async fn create_mcp_server_with_services(
    services: &Services,
    request: McpServerCreateRequest,
) -> Result<McpServerInfoResponse, String> {
    validate_mcp_server_name(&request.name)?;
    let now = now_ms();
    let env = request.env.0;
    let headers = request.headers.0;
    let row = mcp_server::Model {
        id: uuid::Uuid::new_v4().to_string(),
        name: request.name,
        transport_type: request.transport_type,
        command: request.command.0,
        args: request.args.0.map(Json),
        env: None,
        url: request.url.0,
        headers: None,
        // `is_enabled` now means "connect this one at startup", which is
        // not something a server should opt into merely by existing. The
        // user turns it on once they know the configuration works.
        is_enabled: SqlBool::FALSE,
        disabled_tools: Json(Vec::new()),
        default_policy_json: None,
        tool_policies_json: None,
        approved_always_tools_json: None,
        sort_order: 0,
        created_at: now,
        updated_at: now,
    };
    let mut row = services
        .db
        .write(async |tx| mcp_server_ops::create(tx, row).await)
        .await
        .map_err(|e| e.to_string())?;
    if let Err(err) =
        mcp::credentials::save_server_credentials(&services.secrets, &row.id, env.as_ref(), headers.as_ref()).await
    {
        let rollback_id = row.id.clone();
        let _ = services
            .db
            .write(async |tx| mcp_server_ops::delete(tx, &rollback_id).await)
            .await;
        let _ = mcp::credentials::delete_server_credentials(&services.secrets, &row.id).await;
        return Err(err);
    }
    row.env = env.map(Json);
    row.headers = headers.map(Json);
    Ok(row.into())
}

#[tauri::command]
pub async fn create_mcp_server(
    app: tauri::AppHandle,
    request: McpServerCreateRequest,
) -> Result<McpServerInfoResponse, String> {
    let services = app.services();
    create_mcp_server_with_services(&services, request).await
}

async fn update_mcp_server_with_services(
    services: &Services,
    request: McpServerUpdateRequest,
) -> Result<McpServerInfoResponse, String> {
    if let Some(name) = request.name.as_deref() {
        validate_mcp_server_name(name)?;
    }
    let env_patch = request.env;
    let headers_patch = request.headers;

    // If credentials are being modified, verify the server exists and snapshot
    // its previous credentials so a DB failure can roll the vault back cleanly.
    let prior_credentials = if env_patch.is_some() || headers_patch.is_some() {
        // pool-read-before-write: fail fast before off-tx SecretsManager I/O so we never hold a SQLite
        // write lock across keyring/vault access; a subsequent DB failure rolls the secrets back.
        let existing = mcp_server_ops::get(&services.db, &request.id)
            .await
            .map_err(|e| e.to_string())?
            .ok_or_else(|| format!("MCP server `{}` not found", request.id))?;
        let hydrated = mcp::credentials::hydrate_server(&services.secrets, existing).await?;
        mcp::credentials::update_server_credentials(
            &services.secrets,
            &request.id,
            env_patch.as_ref().map(|opt| opt.as_ref()),
            headers_patch.as_ref().map(|opt| opt.as_ref()),
        )
        .await?;
        Some((
            hydrated.env.map(Json::into_inner),
            hydrated.headers.map(Json::into_inner),
        ))
    } else {
        None
    };

    let changeset = McpServerChangeset {
        name: request.name,
        transport_type: request.transport_type,
        command: request.command,
        args: request.args.map(|args| args.map(Json)),
        // Always keep SQLite plaintext columns NULL.
        env: Some(None),
        url: request.url,
        headers: Some(None),
        is_enabled: request.is_enabled.map(SqlBool::from),
        disabled_tools: None,
        default_policy_json: None,
        tool_policies_json: None,
        approved_always_tools_json: None,
        updated_at: Some(now_ms()),
    };
    let row = match services
        .db
        .write(async |tx| mcp_server_ops::update(tx, &request.id, changeset).await)
        .await
    {
        Ok(row) => row,
        Err(err) => {
            if let Some((prev_env, prev_headers)) = prior_credentials {
                let _ = mcp::credentials::update_server_credentials(
                    &services.secrets,
                    &request.id,
                    Some(prev_env.as_ref()),
                    Some(prev_headers.as_ref()),
                )
                .await;
            }
            return Err(err.to_string());
        }
    };
    let row = mcp::credentials::hydrate_server(&services.secrets, row).await?;
    Ok(row.into())
}

#[tauri::command]
pub async fn update_mcp_server(
    app: tauri::AppHandle,
    request: McpServerUpdateRequest,
) -> Result<McpServerInfoResponse, String> {
    let services = app.services();
    update_mcp_server_with_services(&services, request).await
}

async fn delete_mcp_server_with_services(services: &Services, request: McpServerDeleteRequest) -> Result<(), String> {
    let id = request.id;
    services.mcp.disconnect(&id).await;
    services
        .db
        .write(async |tx| mcp_server_ops::delete(tx, &id).await)
        .await
        .map_err(|e| e.to_string())?;
    mcp::credentials::delete_server_credentials(&services.secrets, &id).await?;
    Ok(())
}

#[tauri::command]
pub async fn delete_mcp_server(app: tauri::AppHandle, request: McpServerDeleteRequest) -> Result<(), String> {
    let services = app.services();
    delete_mcp_server_with_services(&services, request).await
}

#[tauri::command]
pub async fn connect_mcp_server(app: tauri::AppHandle, request: McpServerConnectRequest) -> Result<(), String> {
    let id = request.id;
    let services = app.services();
    let server = mcp_server_ops::get(&services.db, &id)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("MCP server `{id}` not found"))?;
    let server = mcp::credentials::hydrate_server(&services.secrets, server).await?;

    let registry = services.mcp.clone();
    registry.connect(&server).await
}

#[tauri::command]
pub async fn disconnect_mcp_server(app: tauri::AppHandle, request: McpServerDisconnectRequest) -> Result<(), String> {
    // Deliberately leaves `is_enabled` alone. Disconnecting is something you do
    // now; auto-connect is something you meant for next time.
    let services = app.services();
    services.mcp.disconnect(&request.id).await;
    Ok(())
}

#[tauri::command]
pub async fn list_mcp_tools(
    app: tauri::AppHandle,
    request: McpToolListRequest,
) -> Result<McpServerToolListResponse, String> {
    let services = app.services();
    let registry = services.mcp.clone();
    let tools = match request.server_id.0 {
        Some(sid) => registry.tools_for_server(&sid),
        None => registry.tools().as_ref().clone(),
    };
    let (global_default, servers) = services
        .db
        .read(async |tx| {
            let global = match mcp::policy::read_global_default(tx).await {
                Ok(policy) => policy,
                Err(error) => return Ok::<_, DbErr>(Err(error)),
            };
            let rows = mcp_server_ops::list(tx).await?;
            Ok(Ok((global, rows)))
        })
        .await
        .map_err(|e| e.to_string())??;
    let by_id: std::collections::HashMap<&str, &mcp_server::Model> =
        servers.iter().map(|s| (s.id.as_str(), s)).collect();
    Ok(tools
        .into_iter()
        .map(|tool| {
            let enabled = registry.is_tool_enabled(&tool.server_id, &tool.name);
            let server_row = by_id.get(tool.server_id.as_str()).copied();
            let resolved = mcp::policy::resolve_tool_policy(
                global_default,
                server_row.and_then(|s| s.default_policy_json.as_ref().map(|j| &j.0)),
                server_row
                    .and_then(|s| s.tool_policies_json.as_ref())
                    .and_then(|j| j.0.get(&tool.name)),
                server_row
                    .and_then(|s| s.approved_always_tools_json.as_ref())
                    .map(|j| j.0.as_slice()),
                &tool.name,
            );
            tool_response(tool, enabled, resolved)
        })
        .collect())
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct McpDefaultPolicyUpdateRequest {
    scope: meridian_core::agent::hooks::ToolScope,
    loading: meridian_core::agent::hooks::ToolLoading,
    approval: meridian_core::agent::hooks::ToolApprovalPolicy,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct McpServerPolicyUpdateRequest {
    server_id: String,
    scope: RequiredNullable<meridian_core::agent::hooks::ToolScope>,
    loading: RequiredNullable<meridian_core::agent::hooks::ToolLoading>,
    approval: RequiredNullable<meridian_core::agent::hooks::ToolApprovalPolicy>,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct McpToolPolicyUpdateRequest {
    server_id: String,
    tool_name: String,
    scope: RequiredNullable<meridian_core::agent::hooks::ToolScope>,
    loading: RequiredNullable<meridian_core::agent::hooks::ToolLoading>,
    approval: RequiredNullable<meridian_core::agent::hooks::ToolApprovalPolicy>,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct McpServerApproveAlwaysToolsRequest {
    server_id: String,
    tool_names: Vec<String>,
}

#[tauri::command]
pub async fn get_mcp_default_policy(app: tauri::AppHandle) -> Result<McpDefaultPolicyInfoResponse, String> {
    let services = app.services();
    let policy = mcp::policy::read_global_default(&services.db).await?;
    Ok(policy.into())
}

#[tauri::command]
pub async fn set_mcp_default_policy(
    app: tauri::AppHandle,
    request: McpDefaultPolicyUpdateRequest,
) -> Result<McpDefaultPolicyInfoResponse, String> {
    let services = app.services();
    let policy = mcp::policy::McpToolPolicy {
        scope: request.scope,
        loading: request.loading,
        approval: request.approval,
    };
    let now = now_ms();
    services
        .db
        .write(
            async |tx| match mcp::policy::write_global_default(tx, policy, now).await {
                Ok(()) => Ok::<_, DbErr>(Ok(())),
                Err(error) => Ok(Err(error)),
            },
        )
        .await
        .map_err(|e| e.to_string())??;
    Ok(policy.into())
}

/// Set or clear server-level MCP policy overrides.
///
/// When `approval` is explicitly set to `always`, snapshots the server's
/// currently connected tool names into `approved_always_tools_json` so
/// existing tools can run automatically while any unseen tools introduced by a
/// future upstream MCP upgrade fall back to `request_approve`.
async fn set_mcp_server_policy_with_services(
    services: &Services,
    request: McpServerPolicyUpdateRequest,
) -> Result<McpServerInfoResponse, String> {
    let override_policy = mcp::policy::McpToolPolicyOverride {
        scope: request.scope.0,
        loading: request.loading.0,
        approval: request.approval.0,
    };
    let connected_tool_names: Vec<String> = services
        .mcp
        .tools_for_server(&request.server_id)
        .into_iter()
        .map(|t| t.name)
        .collect();
    let row = services
        .db
        .write(async |tx| {
            let server = mcp_server_ops::get(tx, &request.server_id)
                .await?
                .ok_or_else(|| DbErr::RecordNotFound(format!("MCP server `{}`", request.server_id)))?;
            let approved_always =
                if override_policy.approval == Some(meridian_core::agent::hooks::ToolApprovalPolicy::Always) {
                    let mut approved = server
                        .approved_always_tools_json
                        .map(Json::into_inner)
                        .unwrap_or_default();
                    for name in &connected_tool_names {
                        if !approved.iter().any(|existing| existing == name) {
                            approved.push(name.clone());
                        }
                    }
                    approved.sort();
                    Some(Some(Json(approved)))
                } else {
                    None
                };
            let default_policy_json = if override_policy.is_empty() {
                Some(None)
            } else {
                Some(Some(Json(override_policy)))
            };
            mcp_server_ops::update(
                tx,
                &request.server_id,
                McpServerChangeset {
                    default_policy_json,
                    approved_always_tools_json: approved_always,
                    updated_at: Some(now_ms()),
                    ..Default::default()
                },
            )
            .await
        })
        .await
        .map_err(|e| e.to_string())?;
    let row = mcp::credentials::hydrate_server(&services.secrets, row).await?;
    Ok(row.into())
}

#[tauri::command]
pub async fn set_mcp_server_policy(
    app: tauri::AppHandle,
    request: McpServerPolicyUpdateRequest,
) -> Result<McpServerInfoResponse, String> {
    let services = app.services();
    set_mcp_server_policy_with_services(&services, request).await
}

/// Set or clear a per-tool MCP policy override keyed by the server-native tool name.
#[tauri::command]
pub async fn set_mcp_tool_policy(
    app: tauri::AppHandle,
    request: McpToolPolicyUpdateRequest,
) -> Result<McpServerInfoResponse, String> {
    if request.tool_name.is_empty() {
        return Err("tool name is empty".into());
    }
    let services = app.services();
    let override_policy = mcp::policy::McpToolPolicyOverride {
        scope: request.scope.0,
        loading: request.loading.0,
        approval: request.approval.0,
    };
    let row = services
        .db
        .write(async |tx| {
            let server = mcp_server_ops::get(tx, &request.server_id)
                .await?
                .ok_or_else(|| DbErr::RecordNotFound(format!("MCP server `{}`", request.server_id)))?;
            let mut map = server.tool_policies_json.map(Json::into_inner).unwrap_or_default();
            if override_policy.is_empty() {
                map.remove(&request.tool_name);
            } else {
                map.insert(request.tool_name.clone(), override_policy);
            }
            let tool_policies_json = if map.is_empty() {
                Some(None)
            } else {
                Some(Some(Json(map)))
            };
            mcp_server_ops::update(
                tx,
                &request.server_id,
                McpServerChangeset {
                    tool_policies_json,
                    updated_at: Some(now_ms()),
                    ..Default::default()
                },
            )
            .await
        })
        .await
        .map_err(|e| e.to_string())?;
    let row = mcp::credentials::hydrate_server(&services.secrets, row).await?;
    Ok(row.into())
}

/// Explicitly acknowledge newly appeared tool names under an `always` server/global policy.
#[tauri::command]
pub async fn set_mcp_approved_always_tools(
    app: tauri::AppHandle,
    request: McpServerApproveAlwaysToolsRequest,
) -> Result<McpServerInfoResponse, String> {
    if request.tool_names.iter().any(|name| name.is_empty()) {
        return Err("tool name is empty".into());
    }
    let services = app.services();
    let row = services
        .db
        .write(async |tx| {
            let server = mcp_server_ops::get(tx, &request.server_id)
                .await?
                .ok_or_else(|| DbErr::RecordNotFound(format!("MCP server `{}`", request.server_id)))?;
            let mut approved = server
                .approved_always_tools_json
                .map(Json::into_inner)
                .unwrap_or_default();
            for name in &request.tool_names {
                if !approved.iter().any(|existing| existing == name) {
                    approved.push(name.clone());
                }
            }
            approved.sort();
            mcp_server_ops::update(
                tx,
                &request.server_id,
                McpServerChangeset {
                    approved_always_tools_json: Some(Some(Json(approved))),
                    updated_at: Some(now_ms()),
                    ..Default::default()
                },
            )
            .await
        })
        .await
        .map_err(|e| e.to_string())?;
    let row = mcp::credentials::hydrate_server(&services.secrets, row).await?;
    Ok(row.into())
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct McpToolEnabledUpdateRequest {
    server_id: String,
    tool_name: String,
    enabled: bool,
}

/// Turn one of a server's tools on or off. The name is the server's own, not
/// the `mcp__…` qualified form. Writes first, then the live snapshot, so a
/// failed save cannot leave the model seeing a tool the row still offers.
#[tauri::command]
pub async fn set_mcp_tool_enabled(
    app: tauri::AppHandle,
    request: McpToolEnabledUpdateRequest,
) -> Result<McpServerInfoResponse, String> {
    if request.tool_name.is_empty() {
        return Err("tool name is empty".into());
    }
    let services = app.services();
    let row = services
        .db
        .write(async |tx| {
            let server = mcp_server_ops::get(tx, &request.server_id)
                .await?
                .ok_or_else(|| DbErr::RecordNotFound(format!("MCP server `{}`", request.server_id)))?;
            let mut names = server.disabled_tools.0.clone();
            if request.enabled {
                names.retain(|name| name != &request.tool_name);
            } else if !names.iter().any(|name| name == &request.tool_name) {
                names.push(request.tool_name.clone());
            }
            mcp_server_ops::update(
                tx,
                &request.server_id,
                McpServerChangeset {
                    disabled_tools: Some(Json(names)),
                    updated_at: Some(now_ms()),
                    ..Default::default()
                },
            )
            .await
        })
        .await
        .map_err(|e| e.to_string())?;
    services
        .mcp
        .set_tool_enabled(&request.server_id, &request.tool_name, request.enabled);
    let row = mcp::credentials::hydrate_server(&services.secrets, row).await?;
    Ok(row.into())
}

/// Whether each server is actually connected.
///
/// The settings page used to infer this from the tool list, which showed a
/// server that connects and exposes nothing as disconnected while its process
/// was running quite happily.
#[tauri::command]
pub async fn list_mcp_connection_statuses(app: tauri::AppHandle) -> Result<McpConnectionStatusListResponse, String> {
    let services = app.services();
    Ok(services
        .mcp
        .all_connection_statuses()
        .into_iter()
        .map(Into::into)
        .collect())
}

#[tauri::command]
pub async fn list_tools(app: tauri::AppHandle) -> Result<McpToolListResponse, String> {
    let services = app.services();
    let tool_registry = &services.tools;
    let mcp_tools = services.mcp.tools();

    // Mode transitions are left out on purpose: which of them is offered follows
    // from the conversation's mode, not from the assistant, so ticking one here
    // would promise something the tool assembly immediately overrides.
    let mut result: McpToolListResponse = tool_registry
        .definitions()
        .iter()
        .filter(|t| !meridian_core::agent::modes::transition_tools().any(|n| n == t.name))
        .map(|t| McpToolInfoResponse {
            name: t.name.clone(),
            description: t.description.clone(),
            source: McpToolSource::Builtin,
            server_name: None,
            admin_only: None,
            needs_approval: None,
            scope: None,
        })
        .collect();

    for t in mcp_tools.iter() {
        // A tool whose name no provider accepts is never offered to a turn
        // (`agent::tool_set`), so it is not offered for selection either.
        if !services.mcp.is_tool_enabled(&t.server_id, &t.name)
            || !meridian_core::agent::tool_names::is_valid_wire_name(&t.qualified_name)
        {
            continue;
        }
        result.push(McpToolInfoResponse {
            name: t.qualified_name.clone(),
            description: t.description.clone(),
            source: McpToolSource::Mcp,
            server_name: Some(t.server_name.clone()),
            admin_only: None,
            needs_approval: None,
            scope: None,
        });
    }

    Ok(result)
}

#[cfg(test)]
mod response_contract_tests {
    use super::*;

    #[test]
    fn tool_response_is_closed_and_complete() {
        let valid = serde_json::json!({
            "name": "read_file",
            "description": "",
            "source": "builtin",
            "admin_only": false,
            "needs_approval": false,
            "scope": "any"
        });
        let response: McpToolInfoResponse = serde_json::from_value(valid).unwrap();
        let serialized = serde_json::to_value(response).unwrap();
        assert!(serialized.get("server_name").is_some_and(serde_json::Value::is_null));

        let unknown_source = serde_json::json!({
            "name": "x", "description": "", "source": "plugin"
        });
        assert!(serde_json::from_value::<McpToolInfoResponse>(unknown_source).is_err());

        let unknown_field = serde_json::json!({
            "name": "x", "description": "", "source": "builtin", "future": true
        });
        assert!(serde_json::from_value::<McpToolInfoResponse>(unknown_field).is_err());
    }

    #[test]
    fn a_server_name_whose_tools_could_not_be_offered_is_refused() {
        assert!(validate_mcp_server_name("Demo MCP").is_ok());
        assert!(validate_mcp_server_name("my-server_2").is_ok());
        assert!(validate_mcp_server_name("文档").is_err());
        assert!(validate_mcp_server_name("docs 文档").is_err());
        assert!(validate_mcp_server_name("   ").is_err());
        assert!(validate_mcp_server_name(&"a".repeat(MAX_MCP_SERVER_NAME)).is_ok());
        assert!(validate_mcp_server_name(&"a".repeat(MAX_MCP_SERVER_NAME + 1)).is_err());
        assert!(
            validate_mcp_server_name(&format!(" {}", "a".repeat(MAX_MCP_SERVER_NAME))).is_err(),
            "padding counts: it is stored, and becomes `_`"
        );
    }

    #[tokio::test]
    async fn creating_or_renaming_a_server_to_an_undeclarable_name_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let services = meridian_core::services::bare_services(dir.path()).await;
        let refused = create_mcp_server_with_services(
            &services,
            serde_json::from_value(serde_json::json!({
                "name": "文档",
                "transport_type": "stdio",
                "command": "npx",
                "args": [],
                "env": null,
                "url": null,
                "headers": null
            }))
            .unwrap(),
        )
        .await;
        assert!(refused.is_err());
        assert!(
            mcp_server_ops::list(&services.db).await.unwrap().is_empty(),
            "nothing was written"
        );

        let created = create_mcp_server_with_services(
            &services,
            serde_json::from_value(serde_json::json!({
                "name": "docs",
                "transport_type": "stdio",
                "command": "npx",
                "args": [],
                "env": null,
                "url": null,
                "headers": null
            }))
            .unwrap(),
        )
        .await
        .unwrap();
        let renamed = update_mcp_server_with_services(
            &services,
            serde_json::from_value(serde_json::json!({ "id": created.id, "name": "文档" })).unwrap(),
        )
        .await;
        assert!(renamed.is_err());
        assert_eq!(
            mcp_server_ops::get(&services.db, &created.id)
                .await
                .unwrap()
                .unwrap()
                .name,
            "docs"
        );
    }

    #[tokio::test]
    async fn mcp_crud_and_policy_commands_keep_sqlite_plaintext_null_and_hydrate_responses() {
        let dir = tempfile::tempdir().unwrap();
        let services = meridian_core::services::bare_services(dir.path()).await;

        let created = create_mcp_server_with_services(
            &services,
            serde_json::from_value(serde_json::json!({
                "name": "Demo MCP",
                "transport_type": "stdio",
                "command": "npx",
                "args": ["-y", "demo"],
                "env": { "TOKEN": "secret-env-1" },
                "url": null,
                "headers": { "Authorization": "Bearer hdr-1" }
            }))
            .unwrap(),
        )
        .await
        .unwrap();

        assert_eq!(
            created.env,
            Some(BTreeMap::from([("TOKEN".into(), "secret-env-1".into())]))
        );
        assert_eq!(
            created.headers,
            Some(BTreeMap::from([("Authorization".into(), "Bearer hdr-1".into())]))
        );

        // SQLite row MUST hold NULL in both env and headers columns.
        let raw = mcp_server_ops::get(&services.db, &created.id).await.unwrap().unwrap();
        assert_eq!(raw.env, None, "SQLite env column must stay NULL");
        assert_eq!(raw.headers, None, "SQLite headers column must stay NULL");

        // Updating only the name keeps secrets intact and hydrated.
        let renamed = update_mcp_server_with_services(
            &services,
            serde_json::from_value(serde_json::json!({
                "id": created.id,
                "name": "Renamed MCP"
            }))
            .unwrap(),
        )
        .await
        .unwrap();
        assert_eq!(renamed.name, "Renamed MCP");
        assert_eq!(renamed.env, created.env);
        assert_eq!(renamed.headers, created.headers);

        // Updating server policy must also return hydrated env/headers.
        let policy_updated = set_mcp_server_policy_with_services(
            &services,
            serde_json::from_value(serde_json::json!({
                "server_id": created.id,
                "scope": "local_only",
                "loading": null,
                "approval": null
            }))
            .unwrap(),
        )
        .await
        .unwrap();
        assert_eq!(policy_updated.env, created.env);
        assert_eq!(policy_updated.headers, created.headers);

        // Explicit null clears headers; list reflects the updated state.
        let cleared = update_mcp_server_with_services(
            &services,
            serde_json::from_value(serde_json::json!({
                "id": created.id,
                "headers": null
            }))
            .unwrap(),
        )
        .await
        .unwrap();
        assert_eq!(cleared.env, created.env);
        assert_eq!(cleared.headers, None);

        let listed = list_mcp_servers_with_services(&services).await.unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].env, created.env);
        assert_eq!(listed[0].headers, None);

        // Deleting removes both DB row and encrypted vault entries.
        delete_mcp_server_with_services(&services, McpServerDeleteRequest { id: created.id.clone() })
            .await
            .unwrap();
        assert_eq!(
            services
                .secrets
                .get(
                    &meridian_core::secrets::SecretScope::Global,
                    &mcp::credentials::env_secret_name(&created.id)
                )
                .await
                .unwrap(),
            None
        );
    }
}
