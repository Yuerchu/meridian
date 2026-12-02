//! Pluggable Foxline `RemoteAgentAdapter` crate for Meridian.
//!
//! Hardcoded single-instance endpoint (`https://api.foxline.art` /
//! `wss://api.foxline.art`), RFC 8628 Device Authorization Grant, REST
//! incremental history provider, WebSocket live transport, and Mode 2
//! client-proxied workspace tool bridge.

pub mod auth;
pub mod client;
pub mod mode2;
pub mod ws;

use std::time::Duration;

use async_trait::async_trait;
use meridian_core::remote_agent::{
    ExposedToolSpec, RemoteAgentAdapter, RemoteAgentConnection, RemoteAgentDescriptor, RemoteAgentEvent,
    RemoteAgentListQuery, RemoteAgentPage, RemoteAuthChallenge, RemoteAuthKind, RemoteAuthStatus, RemoteMessageRecord,
    RemoteSessionCreateParams, RemoteSessionCreated, RemoteSessionListQuery, RemoteSessionMeta, RemoteSessionPage,
};
use meridian_core::services::Services;
use tokio::sync::mpsc;

use crate::auth::FoxlineAuth;
use crate::client::FoxlineRestClient;
use crate::mode2::MAX_TOOL_RESULT_BYTES;

pub const ADAPTER_KIND: &str = "foxline";
pub const FOXLINE_API_BASE: &str = "https://api.foxline.art";
pub const FOXLINE_WS_BASE: &str = "wss://api.foxline.art";

pub struct FoxlineAdapter {
    api_base: String,
    ws_base: String,
    auth: FoxlineAuth,
    rest: FoxlineRestClient,
}

impl Default for FoxlineAdapter {
    fn default() -> Self {
        Self::new()
    }
}

impl FoxlineAdapter {
    pub fn new() -> Self {
        Self::with_base_urls(FOXLINE_API_BASE, FOXLINE_WS_BASE)
    }

    pub fn with_base_urls(api_base: impl Into<String>, ws_base: impl Into<String>) -> Self {
        let api_base = api_base.into().trim_end_matches('/').to_owned();
        let ws_base = ws_base.into().trim_end_matches('/').to_owned();
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(30))
            .build()
            .expect("build reqwest client for FoxlineAdapter");
        let auth = FoxlineAuth::new(api_base.clone(), http.clone());
        let rest = FoxlineRestClient::new(api_base.clone(), http);
        Self {
            api_base,
            ws_base,
            auth,
            rest,
        }
    }
}

#[async_trait]
impl RemoteAgentAdapter for FoxlineAdapter {
    fn descriptor(&self) -> RemoteAgentDescriptor {
        RemoteAgentDescriptor {
            id: ADAPTER_KIND.to_owned(),
            display_name: "Foxline".to_owned(),
            auth_kind: RemoteAuthKind::DeviceCode,
            base_url: Some(self.api_base.clone()),
        }
    }

    fn max_tool_result_bytes(&self) -> usize {
        MAX_TOOL_RESULT_BYTES
    }

    async fn start_auth(&self, services: &Services) -> Result<RemoteAuthChallenge, String> {
        self.auth.start_device_login(services).await
    }

    async fn cancel_auth(&self) -> Result<(), String> {
        self.auth.cancel_device_login();
        Ok(())
    }

    async fn auth_status(&self, services: &Services) -> Result<RemoteAuthStatus, String> {
        self.auth.status(services, ADAPTER_KIND).await
    }

    async fn disconnect(&self, services: &Services) -> Result<(), String> {
        services.remote_agents.close_all_for_adapter(ADAPTER_KIND).await;
        self.auth.disconnect(services).await
    }

    async fn list_agents(&self, services: &Services, query: RemoteAgentListQuery) -> Result<RemoteAgentPage, String> {
        self.rest.list_characters(&self.auth, services, query).await
    }

    async fn list_sessions(
        &self,
        services: &Services,
        query: RemoteSessionListQuery,
    ) -> Result<RemoteSessionPage, String> {
        self.rest.list_conversations(&self.auth, services, query).await
    }

    async fn create_session(
        &self,
        services: &Services,
        params: RemoteSessionCreateParams,
    ) -> Result<RemoteSessionCreated, String> {
        self.rest.create_conversation(&self.auth, services, params).await
    }

    async fn fetch_session_meta(
        &self,
        services: &Services,
        remote_session_id: &str,
    ) -> Result<RemoteSessionMeta, String> {
        self.rest
            .fetch_conversation_meta(&self.auth, services, remote_session_id)
            .await
    }

    async fn fetch_messages(
        &self,
        services: &Services,
        remote_session_id: &str,
        offset: i64,
        limit: i64,
    ) -> Result<Vec<RemoteMessageRecord>, String> {
        self.rest
            .fetch_conversation_messages(&self.auth, services, remote_session_id, offset, limit)
            .await
    }

    async fn connect(
        &self,
        services: &Services,
        remote_session_id: &str,
        _exposed_tools: Vec<ExposedToolSpec>,
    ) -> Result<(Box<dyn RemoteAgentConnection>, mpsc::Receiver<RemoteAgentEvent>), String> {
        let token = self.auth.require_token(services).await?;
        ws::connect_ws(&self.ws_base, remote_session_id, &token).await
    }
}
