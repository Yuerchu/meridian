//! Foxline WebSocket live transport (`wss://api.foxline.art/api/v1/conversations/{id}/ws?token=...`).
//!
//! Key protocol invariants enforced here:
//! - Auth token is passed exclusively via `?token=<jwt>` query parameter
//!   (Foxline's `get_ws_current_user` does not read `Authorization` headers)
//!   and is **never** logged.
//! - Application-level `{"type": "ping"}` heartbeat is driven by the
//!   `ping_interval_seconds` advertised in `connection_established`.
//! - Close codes map deterministically: `4009` -> `SessionBusy` (never auto-retried),
//!   `4001` -> `Unauthorized`, `4003` -> `Forbidden`, `4004` -> `NotFound`,
//!   `4008` -> `Kicked`, `4029` -> `RateLimited`.
//! - `completion_done.finish_reason == "tool_calls"` yields `TurnPaused` (non-terminal);
//!   only `{stop, length, error, interrupted}` yield `TurnFinished`.

use std::time::Duration;

use async_trait::async_trait;
use futures_util::{SinkExt, StreamExt};
use meridian_core::remote_agent::{
    ClientToolExecutionResult, ExposedToolSpec, RemoteAgentConnection, RemoteAgentEvent, RemoteCloseReason,
    RemoteToolConfirmationDecision, RemoteTurnFinishReason,
};
use serde_json::{Value, json};
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::Message;

use crate::client::{
    extract_reasoning_content, extract_text_content, parse_client_tool_ref, parse_confirmation_state,
    parse_message_record, parse_tool_calls,
};
use crate::mode2::{build_mode2_mcp_servers, encode_client_tool_message};

/// Outbound command channel to the single WS writer task.
enum OutboundFrame {
    Text(String),
    Close,
}

pub struct FoxlineWsConnection {
    tx: mpsc::Sender<OutboundFrame>,
}

/// Build the WS URL with `?token=` query parameter without exposing it to logs.
pub fn build_ws_url(ws_base: &str, conversation_id: &str, token: &str) -> Result<String, String> {
    let base = ws_base.trim_end_matches('/');
    let mut parsed = url::Url::parse(&format!("{base}/api/v1/conversations/{conversation_id}/ws"))
        .map_err(|e| format!("invalid Foxline WS URL: {e}"))?;
    parsed.query_pairs_mut().append_pair("token", token);
    Ok(parsed.into())
}

/// Connect to Foxline conversation WebSocket and spawn reader + writer + heartbeat tasks.
pub async fn connect_ws(
    ws_base: &str,
    conversation_id: &str,
    token: &str,
) -> Result<(Box<dyn RemoteAgentConnection>, mpsc::Receiver<RemoteAgentEvent>), String> {
    let url = build_ws_url(ws_base, conversation_id, token)?;
    let (stream, _response) = tokio_tungstenite::connect_async(&url).await.map_err(|error| {
        // Deliberately omit `url` so `?token=` never leaks into logs or UI errors.
        format!("could not connect to Foxline conversation `{conversation_id}` WebSocket: {error}")
    })?;

    let (mut sink, mut source) = stream.split();
    let (out_tx, mut out_rx) = mpsc::channel::<OutboundFrame>(64);
    let (ev_tx, ev_rx) = mpsc::channel::<RemoteAgentEvent>(256);

    // Writer task: owns the WebSocket sink exclusively.
    tokio::spawn(async move {
        while let Some(frame) = out_rx.recv().await {
            match frame {
                OutboundFrame::Text(payload) => {
                    if sink.send(Message::Text(payload.into())).await.is_err() {
                        break;
                    }
                }
                OutboundFrame::Close => {
                    let _ = sink.send(Message::Close(None)).await;
                    break;
                }
            }
        }
    });

    // Reader task: decodes inbound Foxline frames and manages application heartbeat.
    let heartbeat_tx = out_tx.clone();
    let conv_id = conversation_id.to_owned();
    tokio::spawn(async move {
        let mut heartbeat_handle: Option<tokio::task::JoinHandle<()>> = None;
        let mut close_reason = RemoteCloseReason::Normal;

        while let Some(next) = source.next().await {
            match next {
                Ok(Message::Text(text)) => {
                    let Ok(value) = serde_json::from_str::<Value>(text.as_str()) else {
                        tracing::warn!(conversation_id = %conv_id, "ignoring malformed JSON frame from Foxline WS");
                        continue;
                    };
                    let Some(msg_type) = value.get("type").and_then(Value::as_str) else {
                        continue;
                    };

                    if msg_type == "connection_established" {
                        let secs = value
                            .get("ping_interval_seconds")
                            .and_then(Value::as_u64)
                            .unwrap_or(25)
                            .clamp(5, 120);
                        if let Some(prev) = heartbeat_handle.take() {
                            prev.abort();
                        }
                        let tx = heartbeat_tx.clone();
                        heartbeat_handle = Some(tokio::spawn(async move {
                            let mut ticker = tokio::time::interval(Duration::from_secs(secs));
                            ticker.tick().await;
                            loop {
                                ticker.tick().await;
                                let frame = json!({
                                    "type": "ping",
                                    "request_id": uuid::Uuid::new_v4().to_string(),
                                })
                                .to_string();
                                if tx.send(OutboundFrame::Text(frame)).await.is_err() {
                                    break;
                                }
                            }
                        }));
                        continue;
                    }

                    if msg_type == "pong" {
                        continue;
                    }

                    if let Some(event) = translate_inbound_frame(msg_type, &value)
                        && ev_tx.send(event).await.is_err()
                    {
                        break;
                    }
                }
                Ok(Message::Close(frame)) => {
                    close_reason = map_close_frame(frame.as_ref());
                    break;
                }
                Ok(Message::Ping(_)) | Ok(Message::Pong(_)) | Ok(Message::Binary(_)) | Ok(Message::Frame(_)) => {}
                Err(error) => {
                    close_reason = RemoteCloseReason::Transport(error.to_string());
                    break;
                }
            }
        }

        if let Some(handle) = heartbeat_handle {
            handle.abort();
        }
        let _ = ev_tx
            .send(RemoteAgentEvent::ConnectionClosed { reason: close_reason })
            .await;
    });

    Ok((Box::new(FoxlineWsConnection { tx: out_tx }), ev_rx))
}

#[async_trait]
impl RemoteAgentConnection for FoxlineWsConnection {
    async fn send_user_message(&self, request_id: &str, content: &str) -> Result<(), String> {
        let envelope = json!({
            "type": "append_message",
            "request_id": request_id,
            "payload": {
                "message": {
                    "role": "user",
                    "content": content,
                }
            }
        });
        self.send_json(&envelope).await
    }

    async fn request_completion(&self, request_id: &str, exposed_tools: &[ExposedToolSpec]) -> Result<(), String> {
        let payload = if exposed_tools.is_empty() {
            json!({})
        } else {
            let mcp_servers = build_mode2_mcp_servers(exposed_tools)?;
            json!({ "mcp_servers": mcp_servers })
        };
        let envelope = json!({
            "type": "request_completion",
            "request_id": request_id,
            "payload": payload,
        });
        self.send_json(&envelope).await
    }

    async fn send_tool_result(&self, request_id: &str, result: &ClientToolExecutionResult) -> Result<(), String> {
        let tool_message = encode_client_tool_message(result);
        let envelope = json!({
            "type": "append_message",
            "request_id": request_id,
            "payload": {
                "message": tool_message,
            }
        });
        self.send_json(&envelope).await
    }

    async fn send_tool_confirmation(
        &self,
        request_id: &str,
        decision: &RemoteToolConfirmationDecision,
    ) -> Result<(), String> {
        let mut payload = json!({
            "tool_call_id": decision.tool_call_id,
            "accept": decision.accept,
        });
        if let Some(reason) = decision.reason.as_deref() {
            payload["reason"] = json!(reason);
        }
        if decision.accept
            && let Some(edited) = decision.edited_arguments_json.as_deref()
        {
            payload["edited_arguments_json"] = json!(edited);
        }
        let envelope = json!({
            "type": "tool_confirmation_response",
            "request_id": request_id,
            "payload": payload,
        });
        self.send_json(&envelope).await
    }

    async fn stop_completion(&self, request_id: &str) -> Result<(), String> {
        let envelope = json!({
            "type": "stop_completion",
            "request_id": request_id,
            "payload": {},
        });
        self.send_json(&envelope).await
    }

    async fn close(&self) -> Result<(), String> {
        let _ = self.tx.send(OutboundFrame::Close).await;
        Ok(())
    }
}

impl FoxlineWsConnection {
    async fn send_json(&self, value: &Value) -> Result<(), String> {
        let text = serde_json::to_string(value).map_err(|e| format!("failed to serialize Foxline WS frame: {e}"))?;
        self.tx
            .send(OutboundFrame::Text(text))
            .await
            .map_err(|_| "Foxline WebSocket writer is closed.".to_owned())
    }
}

pub fn map_close_code(code: u16, reason: &str) -> RemoteCloseReason {
    match code {
        1000 | 1001 => RemoteCloseReason::Normal,
        4001 => RemoteCloseReason::Unauthorized,
        4003 => RemoteCloseReason::Forbidden(reason.to_owned()),
        4004 => RemoteCloseReason::NotFound,
        4008 => RemoteCloseReason::Kicked(reason.to_owned()),
        4009 => RemoteCloseReason::SessionBusy,
        4029 => RemoteCloseReason::RateLimited,
        other => RemoteCloseReason::Transport(format!("WS close {other}: {reason}")),
    }
}

fn map_close_frame(frame: Option<&tokio_tungstenite::tungstenite::protocol::CloseFrame>) -> RemoteCloseReason {
    match frame {
        Some(f) => map_close_code(u16::from(f.code), f.reason.as_str()),
        None => RemoteCloseReason::Normal,
    }
}

/// Translate one Foxline outbound WebSocket JSON frame into a platform-neutral
/// [`RemoteAgentEvent`].
pub fn translate_inbound_frame(msg_type: &str, value: &Value) -> Option<RemoteAgentEvent> {
    match msg_type {
        "message_appended" => {
            let request_id = value.get("request_id").and_then(Value::as_str).map(str::to_owned);
            let record_val = value.get("record").or_else(|| value.get("message_record"))?.clone();
            let record = parse_message_record(record_val)?;
            Some(RemoteAgentEvent::MessageAppended { request_id, record })
        }
        "llm_thinking_chunk" => {
            let remote_message_id = value.get("record_id").and_then(Value::as_str)?.to_owned();
            let delta = value
                .get("chunk")
                .or_else(|| value.get("content"))
                .or_else(|| value.get("delta"))
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned();
            Some(RemoteAgentEvent::ThinkingDelta {
                remote_message_id,
                delta,
            })
        }
        "llm_text_chunk" => {
            let remote_message_id = value.get("record_id").and_then(Value::as_str)?.to_owned();
            let delta = value
                .get("chunk")
                .or_else(|| value.get("content"))
                .or_else(|| value.get("delta"))
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned();
            Some(RemoteAgentEvent::TextDelta {
                remote_message_id,
                delta,
            })
        }
        "tool_call_chunk" => {
            let remote_message_id = value.get("record_id").and_then(Value::as_str)?.to_owned();
            let call_id = value.get("id").and_then(Value::as_str)?.to_owned();
            let func = value.get("function");
            let name = func
                .and_then(|f| f.get("name"))
                .and_then(Value::as_str)
                .map(str::to_owned);
            let arguments_delta = func
                .and_then(|f| f.get("arguments"))
                .and_then(Value::as_str)
                .map(str::to_owned);
            let client_tool_ref = parse_client_tool_ref(value.get("client_side_tool_ref"));
            let confirmation_state = parse_confirmation_state(value.get("confirmation_state").and_then(Value::as_str));
            Some(RemoteAgentEvent::ToolCallDelta {
                remote_message_id,
                call_id,
                name,
                arguments_delta,
                client_tool_ref,
                confirmation_state,
            })
        }
        "assistant_message_complete" => {
            let envelope = value.get("envelope")?;
            let remote_message_id = envelope.get("id").and_then(Value::as_str)?.to_owned();
            let remote_sequence = envelope.get("order_index").and_then(Value::as_i64);
            let msg = envelope.get("message")?;
            let content = extract_text_content(msg.get("content"));
            let reasoning = extract_reasoning_content(msg.get("thinking").or_else(|| msg.get("reasoning_content")));
            let mut tool_calls = parse_tool_calls(msg.get("tool_calls"));
            // Also merge top-level `client_side_tool_refs` map if present on frame.
            if let Some(refs_obj) = value.get("client_side_tool_refs").and_then(Value::as_object) {
                for tc in &mut tool_calls {
                    if tc.client_tool_ref.is_none()
                        && let Some(ref_val) = refs_obj.get(&tc.id)
                    {
                        tc.client_tool_ref = parse_client_tool_ref(Some(ref_val));
                    }
                }
            }
            let input_tokens = value
                .get("prompt_tokens")
                .and_then(Value::as_i64)
                .filter(|&n| n >= 0)
                .and_then(|n| i32::try_from(n).ok());
            let output_tokens = value
                .get("completion_tokens")
                .and_then(Value::as_i64)
                .filter(|&n| n >= 0)
                .and_then(|n| i32::try_from(n).ok());
            Some(RemoteAgentEvent::AssistantRoundComplete {
                remote_message_id,
                remote_sequence,
                content,
                reasoning,
                tool_calls,
                input_tokens,
                output_tokens,
            })
        }
        "tool_call" => {
            // Foxline's `ToolCallMessage` embeds the projected `ToolMessage` inside `envelope`.
            let envelope = value.get("envelope");
            let msg = envelope.and_then(|e| e.get("message"));
            let tool_call_id = msg
                .and_then(|m| m.get("tool_call_id"))
                .or_else(|| value.get("tool_call_id"))
                .and_then(Value::as_str)?
                .to_owned();
            let content = extract_text_content(
                msg.and_then(|m| m.get("content"))
                    .or_else(|| value.get("result"))
                    .or_else(|| value.get("content")),
            );
            let exec_status = msg
                .and_then(|m| m.get("execution_status"))
                .or_else(|| value.get("execution_status"))
                .and_then(Value::as_str);
            let is_error = value.get("is_error").and_then(Value::as_bool).unwrap_or(false)
                || matches!(
                    exec_status,
                    Some("user_error" | "platform_error" | "parse_error" | "declined")
                );
            let remote_message_id = envelope
                .and_then(|e| e.get("id"))
                .or_else(|| value.get("record_id"))
                .and_then(Value::as_str)
                .map(str::to_owned);
            let remote_sequence = envelope
                .and_then(|e| e.get("order_index"))
                .or_else(|| value.get("order_index"))
                .and_then(Value::as_i64);
            Some(RemoteAgentEvent::ServerToolResult {
                remote_message_id,
                remote_sequence,
                tool_call_id,
                content,
                is_error,
            })
        }
        "conversation_title_update" => {
            let title = value.get("title").and_then(Value::as_str)?.to_owned();
            Some(RemoteAgentEvent::TitleUpdated { title })
        }
        "completion_done" => {
            let finish_reason = value.get("finish_reason").and_then(Value::as_str).unwrap_or("stop");
            match finish_reason {
                "tool_calls" => Some(RemoteAgentEvent::TurnPaused),
                "length" => Some(RemoteAgentEvent::TurnFinished {
                    reason: RemoteTurnFinishReason::Length,
                    message: None,
                }),
                "interrupted" => Some(RemoteAgentEvent::TurnFinished {
                    reason: RemoteTurnFinishReason::Interrupted,
                    message: None,
                }),
                "error" => Some(RemoteAgentEvent::TurnFinished {
                    reason: RemoteTurnFinishReason::Error,
                    message: value.get("message").and_then(Value::as_str).map(str::to_owned),
                }),
                _ => Some(RemoteAgentEvent::TurnFinished {
                    reason: RemoteTurnFinishReason::Stop,
                    message: None,
                }),
            }
        }
        "stop_completion" | "completion_stopped" => Some(RemoteAgentEvent::TurnFinished {
            reason: RemoteTurnFinishReason::Interrupted,
            message: None,
        }),
        "error" => Some(RemoteAgentEvent::Error {
            code: value.get("code").and_then(Value::as_str).map(str::to_owned),
            message: value
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("Unknown Foxline error")
                .to_owned(),
        }),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use axum::Router;
    use axum::extract::ws::{CloseFrame, Message as AxumWsMsg, WebSocket, WebSocketUpgrade};
    use axum::routing::get;

    use super::*;

    #[test]
    fn maps_foxline_close_codes_and_finish_reasons() {
        assert_eq!(
            map_close_code(4009, "Conversation busy"),
            RemoteCloseReason::SessionBusy
        );
        assert_eq!(map_close_code(4001, "Invalid token"), RemoteCloseReason::Unauthorized);
        assert_eq!(map_close_code(4029, "Rate limited"), RemoteCloseReason::RateLimited);

        let paused = translate_inbound_frame(
            "completion_done",
            &json!({"type": "completion_done", "finish_reason": "tool_calls"}),
        );
        assert!(matches!(paused, Some(RemoteAgentEvent::TurnPaused)));

        let stopped = translate_inbound_frame(
            "completion_done",
            &json!({"type": "completion_done", "finish_reason": "stop"}),
        );
        assert!(matches!(
            stopped,
            Some(RemoteAgentEvent::TurnFinished {
                reason: RemoteTurnFinishReason::Stop,
                ..
            })
        ));

        let text_chunk = translate_inbound_frame(
            "llm_text_chunk",
            &json!({"type": "llm_text_chunk", "record_id": "r1", "chunk": "hello "}),
        );
        assert!(matches!(
            text_chunk,
            Some(RemoteAgentEvent::TextDelta { ref remote_message_id, ref delta })
            if remote_message_id == "r1" && delta == "hello "
        ));

        let thinking_chunk = translate_inbound_frame(
            "llm_thinking_chunk",
            &json!({"type": "llm_thinking_chunk", "record_id": "r1", "chunk": "pondering"}),
        );
        assert!(matches!(
            thinking_chunk,
            Some(RemoteAgentEvent::ThinkingDelta { ref remote_message_id, ref delta })
            if remote_message_id == "r1" && delta == "pondering"
        ));

        let server_tool = translate_inbound_frame(
            "tool_call",
            &json!({
                "type": "tool_call",
                "envelope": {
                    "id": "rec-tool-1",
                    "message": {
                        "role": "tool",
                        "tool_call_id": "tc-1",
                        "content": "search result",
                        "execution_status": "success"
                    }
                }
            }),
        );
        assert!(matches!(
            server_tool,
            Some(RemoteAgentEvent::ServerToolResult {
                ref tool_call_id,
                ref content,
                is_error: false,
                ..
            }) if tool_call_id == "tc-1" && content == "search result"
        ));

        let stop_frame = translate_inbound_frame("stop_completion", &json!({"type": "stop_completion"}));
        assert!(matches!(
            stop_frame,
            Some(RemoteAgentEvent::TurnFinished {
                reason: RemoteTurnFinishReason::Interrupted,
                ..
            })
        ));
    }

    #[tokio::test]
    async fn ws_connects_exchanges_frames_and_maps_4009_busy() {
        async fn ws_busy_handler(ws: WebSocketUpgrade) -> impl axum::response::IntoResponse {
            ws.on_upgrade(|mut socket: WebSocket| async move {
                let _ = socket
                    .send(AxumWsMsg::Close(Some(CloseFrame {
                        code: 4009,
                        reason: "Conversation busy".into(),
                    })))
                    .await;
            })
        }

        let app = Router::new().route("/api/v1/conversations/{id}/ws", get(ws_busy_handler));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });

        let (_conn, mut rx) = connect_ws(&format!("ws://{addr}"), "conv-1", "jwt-secret")
            .await
            .unwrap();
        let ev = tokio::time::timeout(Duration::from_secs(3), rx.recv())
            .await
            .unwrap()
            .unwrap();
        assert!(matches!(
            ev,
            RemoteAgentEvent::ConnectionClosed {
                reason: RemoteCloseReason::SessionBusy
            }
        ));
    }

    #[tokio::test]
    async fn request_completion_omits_mcp_servers_when_no_tools_exposed() {
        let (tx, mut rx) = mpsc::channel(4);
        let conn = FoxlineWsConnection { tx };
        conn.request_completion("req-1", &[]).await.unwrap();
        let Some(OutboundFrame::Text(raw)) = rx.recv().await else {
            panic!("expected text frame");
        };
        let v: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(v["type"], "request_completion");
        assert!(v["payload"].get("mcp_servers").is_none());
    }
}
