//! Standalone Android has no local background shell runner. A remote Android
//! client routes these commands to its desktop host before Tauri sees this
//! stub; standalone Android answers read queries with empty lists instead of
//! failing with an unknown-command transport error on every conversation open.

use meridian_core::db::entity::background_task::{BackgroundKind, BackgroundRunner, BackgroundState};

#[derive(Debug, Clone, serde::Serialize)]
pub struct BackgroundTaskInfoResponse {
    pub id: String,
    pub conversation_id: String,
    pub runner: BackgroundRunner,
    pub kind: BackgroundKind,
    pub command: Option<String>,
    pub description: Option<String>,
    pub state: BackgroundState,
    pub exit_code: Option<i32>,
    pub ended_reason: Option<String>,
    pub output_bytes: i64,
    pub output_truncated: bool,
    pub started_at: i64,
    pub ended_at: Option<i64>,
    pub notified: bool,
}

pub type BackgroundTaskListResponse = Vec<BackgroundTaskInfoResponse>;

#[derive(Debug, Clone, serde::Serialize)]
pub struct BackgroundTaskCountInfoResponse {
    pub conversation_id: String,
    pub running: i64,
}

pub type BackgroundTaskCountListResponse = Vec<BackgroundTaskCountInfoResponse>;

#[derive(Debug, Clone, serde::Serialize)]
pub struct BackgroundTaskOutputInfoResponse {
    pub task: BackgroundTaskInfoResponse,
    pub offset: u64,
    pub content: String,
    pub next_offset: u64,
    pub total_bytes: u64,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BackgroundTaskListRequest {
    conversation_id: String,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BackgroundTaskStopRequest {
    conversation_id: String,
    id: String,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BackgroundTaskOutputReadRequest {
    conversation_id: String,
    id: String,
    offset: u64,
}

#[tauri::command]
pub async fn list_background_tasks(
    _app: tauri::AppHandle,
    request: BackgroundTaskListRequest,
) -> Result<BackgroundTaskListResponse, String> {
    let _ = &request.conversation_id;
    Ok(Vec::new())
}

#[tauri::command]
pub async fn list_background_task_counts(_app: tauri::AppHandle) -> Result<BackgroundTaskCountListResponse, String> {
    Ok(Vec::new())
}

#[tauri::command]
pub async fn stop_background_task(
    _app: tauri::AppHandle,
    request: BackgroundTaskStopRequest,
) -> Result<BackgroundTaskInfoResponse, String> {
    let _ = (&request.conversation_id, &request.id);
    Err("background shell tasks require a connected Meridian desktop host".into())
}

#[tauri::command]
pub async fn read_background_task_output(
    _app: tauri::AppHandle,
    request: BackgroundTaskOutputReadRequest,
) -> Result<BackgroundTaskOutputInfoResponse, String> {
    let _ = (&request.conversation_id, &request.id, request.offset);
    Err("background shell tasks require a connected Meridian desktop host".into())
}
