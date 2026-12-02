//! Foxline REST client and DTO → platform-neutral `RemoteMessageRecord` translation.

use meridian_core::remote_agent::{
    RemoteAgentListQuery, RemoteAgentPage, RemoteAgentSummary, RemoteClientToolRef, RemoteMessageRecord,
    RemoteMessageRole, RemoteSessionCreateParams, RemoteSessionCreated, RemoteSessionListQuery, RemoteSessionMeta,
    RemoteSessionPage, RemoteSessionSummary, RemoteToolCall, RemoteToolConfirmationState,
};
use meridian_core::services::Services;
use reqwest::StatusCode;
use serde::Deserialize;
use serde_json::Value;

use crate::auth::FoxlineAuth;

pub struct FoxlineRestClient {
    api_base: String,
    http: reqwest::Client,
}

impl FoxlineRestClient {
    pub fn new(api_base: String, http: reqwest::Client) -> Self {
        Self { api_base, http }
    }

    pub async fn list_characters(
        &self,
        auth: &FoxlineAuth,
        services: &Services,
        query: RemoteAgentListQuery,
    ) -> Result<RemoteAgentPage, String> {
        let token = auth.require_token(services).await?;
        let limit = if query.limit == 0 { 50 } else { query.limit.min(100) };
        let trimmed_search = query.search.as_deref().map(str::trim).filter(|s| !s.is_empty());
        let mut params: Vec<(&str, String)> = vec![
            ("offset", query.offset.to_string()),
            ("limit", limit.to_string()),
            ("dedup", "true".into()),
        ];
        // Foxline's `SearchQueryStr64` enforces `minLength: 2` on `?search=`.
        let server_search = trimmed_search.filter(|s| s.chars().count() >= 2);
        if let Some(search) = server_search {
            params.push(("search", search.to_owned()));
        }

        let url = format!("{}/api/v1/characters", self.api_base);
        let resp = self
            .http
            .get(&url)
            .bearer_auth(&token)
            .query(&params)
            .send()
            .await
            .map_err(|e| format!("Foxline list_characters failed: {e}"))?;

        let dto: CharacterListResponseDto = decode_json(auth, resp, "list_characters").await?;
        let (total, raw_items) = dto.into_flat();
        let mut items: Vec<RemoteAgentSummary> = raw_items
            .into_iter()
            .map(|c| RemoteAgentSummary {
                id: c.id,
                name: c.name,
                description: c.description,
                avatar_url: c.avatar_url,
                model_name: c.llm.and_then(|l| l.name.or(l.model_name)),
            })
            .collect();
        if let Some(short) = trimmed_search.filter(|s| s.chars().count() < 2) {
            let needle = short.to_lowercase();
            items.retain(|c| {
                c.name.to_lowercase().contains(&needle)
                    || c.description
                        .as_deref()
                        .is_some_and(|d| d.to_lowercase().contains(&needle))
            });
        }
        Ok(RemoteAgentPage { total, items })
    }

    pub async fn list_conversations(
        &self,
        auth: &FoxlineAuth,
        services: &Services,
        query: RemoteSessionListQuery,
    ) -> Result<RemoteSessionPage, String> {
        let token = auth.require_token(services).await?;
        let limit = if query.limit == 0 { 50 } else { query.limit.min(100) };
        let url = format!("{}/api/v1/conversations", self.api_base);
        let resp = self
            .http
            .get(&url)
            .bearer_auth(&token)
            .query(&[
                ("offset", query.offset.to_string()),
                ("limit", limit.to_string()),
                ("desc", "true".to_owned()),
                ("order", "last_message_at".to_owned()),
            ])
            .send()
            .await
            .map_err(|e| format!("Foxline list_conversations failed: {e}"))?;

        let dto: ListResponseDto<ConversationDto> = decode_json(auth, resp, "list_conversations").await?;
        Ok(RemoteSessionPage {
            total: dto.count,
            items: dto.items.into_iter().map(Into::into).collect(),
        })
    }

    pub async fn create_conversation(
        &self,
        auth: &FoxlineAuth,
        services: &Services,
        params: RemoteSessionCreateParams,
    ) -> Result<RemoteSessionCreated, String> {
        let token = auth.require_token(services).await?;
        let url = format!("{}/api/v1/conversations", self.api_base);
        // Foxline's `POST /api/v1/conversations` takes `character_id` as a query
        // parameter (`OwnUserCharacterConfigDep`), NOT in `ConversationCreateRequest`
        // (`extra='forbid'`).
        let mut body = serde_json::json!({});
        if let Some(title) = params.title.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            body["title"] = serde_json::json!(title);
        }

        let resp = self
            .http
            .post(&url)
            .bearer_auth(&token)
            .query(&[("character_id", params.remote_agent_id.as_str())])
            .json(&body)
            .send()
            .await
            .map_err(|e| format!("Foxline create_conversation failed: {e}"))?;

        let dto: ConversationDto = decode_json(auth, resp, "create_conversation").await?;
        let adapter_state_json = dto
            .user_character_config_id
            .as_ref()
            .map(|id| serde_json::json!({ "user_character_config_id": id }).to_string());
        Ok(RemoteSessionCreated {
            remote_session_id: dto.id,
            title: dto.title.unwrap_or_default(),
            remote_agent_id: dto.character_id.unwrap_or(params.remote_agent_id),
            remote_agent_name: dto.character_name.unwrap_or_else(|| "Foxline Agent".into()),
            adapter_state_json,
        })
    }

    pub async fn fetch_conversation_meta(
        &self,
        auth: &FoxlineAuth,
        services: &Services,
        remote_session_id: &str,
    ) -> Result<RemoteSessionMeta, String> {
        let token = auth.require_token(services).await?;
        let url = format!("{}/api/v1/conversations/{remote_session_id}", self.api_base);
        let resp = self
            .http
            .get(&url)
            .bearer_auth(&token)
            .query(&[("view", "meta")])
            .send()
            .await
            .map_err(|e| format!("Foxline fetch_conversation_meta failed: {e}"))?;

        let dto: ConversationDto = decode_json(auth, resp, "fetch_conversation_meta").await?;
        let adapter_state_json = dto
            .user_character_config_id
            .as_ref()
            .map(|id| serde_json::json!({ "user_character_config_id": id }).to_string());
        Ok(RemoteSessionMeta {
            remote_session_id: dto.id,
            title: dto.title.unwrap_or_default(),
            remote_agent_id: dto.character_id.unwrap_or_default(),
            remote_agent_name: dto.character_name.unwrap_or_else(|| "Foxline Agent".into()),
            message_count: dto.message_count.unwrap_or(0),
            adapter_state_json,
        })
    }

    pub async fn fetch_conversation_messages(
        &self,
        auth: &FoxlineAuth,
        services: &Services,
        remote_session_id: &str,
        offset: i64,
        limit: i64,
    ) -> Result<Vec<RemoteMessageRecord>, String> {
        let token = auth.require_token(services).await?;
        let url = format!("{}/api/v1/conversations/{remote_session_id}", self.api_base);
        let resp = self
            .http
            .get(&url)
            .bearer_auth(&token)
            .query(&[
                ("view", "detail".to_owned()),
                ("offset", offset.max(0).to_string()),
                ("limit", limit.clamp(1, 200).to_string()),
                ("desc", "false".to_owned()),
            ])
            .send()
            .await
            .map_err(|e| format!("Foxline fetch_conversation_messages failed: {e}"))?;

        let dto: ConversationDto = decode_json(auth, resp, "fetch_conversation_messages").await?;
        Ok(dto
            .messages
            .unwrap_or_default()
            .into_iter()
            .filter_map(parse_message_record)
            .collect())
    }
}

async fn decode_json<T: for<'de> Deserialize<'de>>(
    auth: &FoxlineAuth,
    resp: reqwest::Response,
    op: &str,
) -> Result<T, String> {
    let status = resp.status();
    if status == StatusCode::UNAUTHORIZED {
        auth.mark_expired("Foxline API token is invalid or expired (401).");
        return Err("Foxline authentication expired (401). Please sign in again.".into());
    }
    if !status.is_success() {
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("Foxline {op} failed ({status}): {body}"));
    }
    resp.json::<T>()
        .await
        .map_err(|e| format!("Foxline {op} returned unexpected JSON: {e}"))
}

#[derive(Debug, Deserialize)]
struct ListResponseDto<T> {
    count: u64,
    items: Vec<T>,
}

#[derive(Debug, Deserialize)]
struct ScopedBucketsDto<T> {
    all: Option<ListResponseDto<T>>,
    own: Option<ListResponseDto<T>>,
    public: Option<ListResponseDto<T>>,
}

#[derive(Debug, Deserialize)]
#[serde(untagged)]
enum CharacterListResponseDto {
    Flat(ListResponseDto<CharacterItemDto>),
    Buckets(ScopedBucketsDto<CharacterItemDto>),
}

impl CharacterListResponseDto {
    fn into_flat(self) -> (u64, Vec<CharacterItemDto>) {
        match self {
            Self::Flat(list) => (list.count, list.items),
            Self::Buckets(buckets) => {
                let mut total = 0u64;
                let mut items = Vec::new();
                for bucket in [buckets.all, buckets.own, buckets.public].into_iter().flatten() {
                    total = total.saturating_add(bucket.count);
                    items.extend(bucket.items);
                }
                (total, items)
            }
        }
    }
}

#[derive(Debug, Deserialize)]
struct CharacterLlmDto {
    name: Option<String>,
    model_name: Option<String>,
}

#[derive(Debug, Deserialize)]
struct CharacterItemDto {
    id: String,
    name: String,
    description: Option<String>,
    avatar_url: Option<String>,
    llm: Option<CharacterLlmDto>,
}

#[derive(Debug, Deserialize)]
struct ConversationDto {
    id: String,
    title: Option<String>,
    character_id: Option<String>,
    character_name: Option<String>,
    user_character_config_id: Option<String>,
    message_count: Option<i64>,
    last_message_at: Option<Value>,
    updated_at: Option<Value>,
    messages: Option<Vec<Value>>,
}

impl From<ConversationDto> for RemoteSessionSummary {
    fn from(dto: ConversationDto) -> Self {
        Self {
            remote_session_id: dto.id,
            title: dto.title.unwrap_or_else(|| "Untitled".into()),
            remote_agent_id: dto.character_id.unwrap_or_default(),
            remote_agent_name: dto.character_name.unwrap_or_else(|| "Foxline Agent".into()),
            message_count: dto.message_count.unwrap_or(0),
            updated_at_ms: parse_timestamp_ms(dto.last_message_at.as_ref().or(dto.updated_at.as_ref())),
        }
    }
}

/// Parse one Foxline `MessageRecordInfoResponse` JSON object into a normalized
/// [`RemoteMessageRecord`].
pub fn parse_message_record(raw: Value) -> Option<RemoteMessageRecord> {
    let id = raw.get("id").and_then(Value::as_str)?.to_owned();
    let seq = raw.get("order_index").and_then(Value::as_i64).unwrap_or(0);
    let created_at_ms = parse_timestamp_ms(raw.get("created_at"));
    let msg = raw.get("message")?;
    let role_str = msg.get("role").and_then(Value::as_str)?;
    let role = match role_str {
        "user" => RemoteMessageRole::User,
        "assistant" => RemoteMessageRole::Assistant,
        "tool" => RemoteMessageRole::Tool,
        "system" | "developer" => RemoteMessageRole::System,
        _ => return None,
    };

    let content = extract_text_content(msg.get("content"));
    let reasoning = extract_reasoning_content(msg.get("thinking").or_else(|| msg.get("reasoning_content")));
    let tool_calls = parse_tool_calls(msg.get("tool_calls"));
    let tool_call_id = msg.get("tool_call_id").and_then(Value::as_str).map(str::to_owned);
    let tool_is_error = msg
        .get("execution_status")
        .and_then(Value::as_str)
        .map(|s| matches!(s, "user_error" | "platform_error" | "parse_error" | "declined"));

    Some(RemoteMessageRecord {
        remote_message_id: id,
        remote_sequence: seq,
        role,
        content,
        reasoning,
        tool_calls,
        tool_call_id,
        tool_is_error,
        created_at_ms,
    })
}

pub fn extract_text_content(value: Option<&Value>) -> String {
    match value {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(parts)) => {
            let mut out = String::new();
            for part in parts {
                if let Some(text) = part.get("text").and_then(Value::as_str) {
                    if !out.is_empty() {
                        out.push('\n');
                    }
                    out.push_str(text);
                }
            }
            out
        }
        Some(other) => other.to_string(),
    }
}

pub fn extract_reasoning_content(value: Option<&Value>) -> Option<String> {
    let text = extract_text_content(value);
    if text.is_empty() { None } else { Some(text) }
}

pub fn parse_confirmation_state(value: Option<&str>) -> RemoteToolConfirmationState {
    match value {
        Some("pending") => RemoteToolConfirmationState::Pending,
        Some("awaiting_input") => RemoteToolConfirmationState::AwaitingInput,
        Some("approved") => RemoteToolConfirmationState::Approved,
        Some("rejected") => RemoteToolConfirmationState::Rejected,
        _ => RemoteToolConfirmationState::None,
    }
}

pub fn parse_client_tool_ref(value: Option<&Value>) -> Option<RemoteClientToolRef> {
    let obj = value?.as_object()?;
    let label = obj.get("label")?.as_str()?.to_owned();
    let original_tool_name = obj.get("original_tool_name")?.as_str()?.to_owned();
    Some(RemoteClientToolRef {
        label,
        original_tool_name,
    })
}

pub fn parse_tool_calls(value: Option<&Value>) -> Vec<RemoteToolCall> {
    let Some(arr) = value.and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let Some(id) = item.get("id").and_then(Value::as_str) else {
            continue;
        };
        let func = item.get("function");
        let name = func
            .and_then(|f| f.get("name"))
            .and_then(Value::as_str)
            .or_else(|| item.get("name").and_then(Value::as_str))
            .unwrap_or("tool")
            .to_owned();
        let arguments = func
            .and_then(|f| f.get("arguments"))
            .and_then(Value::as_str)
            .or_else(|| item.get("arguments").and_then(Value::as_str))
            .unwrap_or("{}")
            .to_owned();
        let confirmation_state = parse_confirmation_state(item.get("confirmation_state").and_then(Value::as_str));
        let client_tool_ref = parse_client_tool_ref(item.get("client_side_tool_ref"));
        out.push(RemoteToolCall {
            id: id.to_owned(),
            name,
            arguments,
            confirmation_state,
            client_tool_ref,
        });
    }
    out
}

fn parse_timestamp_ms(value: Option<&Value>) -> i64 {
    match value {
        Some(Value::String(s)) => chrono::DateTime::parse_from_rfc3339(s)
            .map(|dt| dt.timestamp_millis())
            .unwrap_or_else(|_| meridian_core::util::now_ms()),
        Some(Value::Number(n)) => n.as_i64().unwrap_or_else(meridian_core::util::now_ms),
        _ => meridian_core::util::now_ms(),
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn parses_foxline_rfc3339_timestamps_to_epoch_ms() {
        let ts = parse_timestamp_ms(Some(&json!("2026-12-02T07:45:00.500000Z")));
        assert_eq!(ts, 1_796_197_500_500);
    }

    #[test]
    fn decodes_both_flat_and_scoped_bucket_character_lists() {
        let flat: CharacterListResponseDto = serde_json::from_value(json!({
            "count": 1,
            "items": [{ "id": "c1", "name": "Alpha" }]
        }))
        .unwrap();
        let (count, items) = flat.into_flat();
        assert_eq!(count, 1);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].id, "c1");

        let buckets: CharacterListResponseDto = serde_json::from_value(json!({
            "own": { "count": 1, "items": [{ "id": "own-1", "name": "Mine" }] },
            "public": { "count": 2, "items": [{ "id": "pub-1", "name": "Public" }] }
        }))
        .unwrap();
        let (count, items) = buckets.into_flat();
        assert_eq!(count, 3);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].id, "own-1");
        assert_eq!(items[1].id, "pub-1");
    }
}
