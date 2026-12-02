//! Foxline Mode 2 client-proxied ephemeral MCP wire encoding & validation.
//!
//! Aligns strictly with Foxline's `sqlmodels/character/tools/mcp/config.py`,
//! `constants.py`, and `ToolMessageBase` contracts:
//! - Single `MCPServerConfig { label: "meridian", server_url: None, tools: [...] }`
//! - Tool count <= 32, prefixed name `mcp_{label}_{name}` matches
//!   `^[a-zA-Z0-9_-]{1,64}$`
//! - `description` <= 8,000 chars, compact JSON `inputSchema` <= 16,000 bytes
//!   with root `type == "object"`
//! - `ToolMessageBase` strictly forbids server-authoritative fields
//!   (`duration_ms`, `execution_status`, `show_result`, `show_call`) and
//!   carries only `{ role: "tool", tool_call_id, content, client_reported_success }`.

use meridian_core::remote_agent::{ClientToolExecutionResult, ExposedToolSpec, truncate_utf8};
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const FOXLINE_MCP_LABEL: &str = "meridian";
pub const MAX_TOOLS_PER_SERVER: usize = 32;
pub const MAX_PROVIDER_TOOL_NAME_LEN: usize = 64;
pub const MAX_DESCRIPTION_CHARS: usize = 8_000;
pub const MAX_INPUT_SCHEMA_BYTES: usize = 16_000;
pub const MAX_TOOL_RESULT_BYTES: usize = 60_000;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FoxlineMcpToolDefinition {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(rename = "inputSchema")]
    pub input_schema: Value,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FoxlineMcpServerConfig {
    pub label: String,
    pub tools: Vec<FoxlineMcpToolDefinition>,
}

/// Strictly typed client-submitted `ToolMessageBase` for Foxline WS
/// `append_message`. Deliberately omits all server-authoritative fields
/// (`duration_ms`, `execution_status`, `show_result`, `show_call`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct FoxlineClientToolMessage {
    pub role: &'static str,
    pub tool_call_id: String,
    pub content: String,
    pub client_reported_success: bool,
}

pub fn is_valid_provider_tool_name(label: &str, raw_name: &str) -> bool {
    let prefixed = format!("mcp_{label}_{raw_name}");
    !prefixed.is_empty()
        && prefixed.len() <= MAX_PROVIDER_TOOL_NAME_LEN
        && prefixed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// Encode Meridian's exposed workspace tools into Foxline's Mode 2
/// `mcp_servers` array (single server with `label = "meridian"`).
pub fn build_mode2_mcp_servers(specs: &[ExposedToolSpec]) -> Result<Vec<FoxlineMcpServerConfig>, String> {
    if specs.len() > MAX_TOOLS_PER_SERVER {
        return Err(format!(
            "too many exposed tools for one Foxline Mode 2 server: {} > {}",
            specs.len(),
            MAX_TOOLS_PER_SERVER
        ));
    }

    let mut tools = Vec::with_capacity(specs.len());
    for spec in specs {
        if !is_valid_provider_tool_name(FOXLINE_MCP_LABEL, &spec.name) {
            return Err(format!(
                "tool name `{}` violates Foxline provider tool name rules under label `{}`",
                spec.name, FOXLINE_MCP_LABEL
            ));
        }

        if spec.input_schema.get("type").and_then(Value::as_str) != Some("object") {
            return Err(format!(
                "tool `{}` inputSchema must have root `type: \"object\"`",
                spec.name
            ));
        }

        let schema_bytes = serde_json::to_vec(&spec.input_schema)
            .map_err(|e| format!("cannot serialize inputSchema for `{}`: {e}", spec.name))?;
        if schema_bytes.len() > MAX_INPUT_SCHEMA_BYTES {
            return Err(format!(
                "tool `{}` inputSchema exceeds {} bytes ({} bytes)",
                spec.name,
                MAX_INPUT_SCHEMA_BYTES,
                schema_bytes.len()
            ));
        }

        let description = if spec.description.trim().is_empty() {
            None
        } else if spec.description.chars().count() > MAX_DESCRIPTION_CHARS {
            Some(spec.description.chars().take(MAX_DESCRIPTION_CHARS).collect())
        } else {
            Some(spec.description.clone())
        };

        tools.push(FoxlineMcpToolDefinition {
            name: spec.name.clone(),
            description,
            input_schema: spec.input_schema.clone(),
        });
    }

    Ok(vec![FoxlineMcpServerConfig {
        label: FOXLINE_MCP_LABEL.to_owned(),
        tools,
    }])
}

/// Encode a local tool execution result into Foxline's strict `ToolMessageBase`.
pub fn encode_client_tool_message(result: &ClientToolExecutionResult) -> FoxlineClientToolMessage {
    FoxlineClientToolMessage {
        role: "tool",
        tool_call_id: result.tool_call_id.clone(),
        content: truncate_utf8(&result.content, MAX_TOOL_RESULT_BYTES),
        client_reported_success: result.is_success,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_all_ten_workspace_tools_within_foxline_limits() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let services = rt.block_on(meridian_core::services::bare_services(dir.path()));
        let exposed = meridian_core::remote_agent::build_exposed_workspace_tools(&services);
        let servers = build_mode2_mcp_servers(&exposed).unwrap();
        assert_eq!(servers.len(), 1);
        assert_eq!(servers[0].label, "meridian");
        assert_eq!(servers[0].tools.len(), exposed.len());
        let wire = serde_json::to_value(&servers[0]).unwrap();
        assert!(wire.get("server_url").is_none());
        for t in wire["tools"].as_array().unwrap() {
            assert_eq!(t["inputSchema"]["type"], "object");
        }
    }

    #[test]
    fn rejects_invalid_tool_name_and_oversized_schema() {
        let bad_name = vec![ExposedToolSpec {
            name: "bad tool name!".into(),
            description: "desc".into(),
            input_schema: serde_json::json!({"type": "object"}),
        }];
        assert!(build_mode2_mcp_servers(&bad_name).is_err());

        let huge_schema = vec![ExposedToolSpec {
            name: "read_file".into(),
            description: "desc".into(),
            input_schema: serde_json::json!({
                "type": "object",
                "description": "x".repeat(MAX_INPUT_SCHEMA_BYTES + 100),
            }),
        }];
        assert!(build_mode2_mcp_servers(&huge_schema).is_err());
    }

    #[test]
    fn tool_message_omits_all_server_authoritative_fields() {
        let msg = encode_client_tool_message(&ClientToolExecutionResult {
            tool_call_id: "call_abc".into(),
            content: "ok".into(),
            is_success: true,
            denied: false,
        });
        let json = serde_json::to_value(&msg).unwrap();
        let obj = json.as_object().unwrap();
        assert_eq!(obj.len(), 4);
        assert_eq!(obj["role"], "tool");
        assert_eq!(obj["tool_call_id"], "call_abc");
        assert_eq!(obj["content"], "ok");
        assert_eq!(obj["client_reported_success"], true);
        for forbidden in ["duration_ms", "execution_status", "show_result", "show_call"] {
            assert!(!obj.contains_key(forbidden), "must never send {forbidden}");
        }
    }
}
