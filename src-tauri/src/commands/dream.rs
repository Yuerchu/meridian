//! Auto-Dream background memory consolidation IPC commands.

use crate::ServicesExt;
use meridian_core::agent::dream::{self, DreamConfig, DreamModelSelection};
use meridian_core::db::entity::dream_run::DreamTrigger;
use meridian_core::db::entity::memory::{GLOBAL_SCOPE_ID, MemoryScope};
use meridian_core::db::sea::ops::dream as dream_ops;
use meridian_core::util::now_ms;

pub use meridian_core::ipc::dream::{
    DreamConfigInfoResponse, DreamConfigUpdateRequest, DreamRunInfoResponse, DreamRunListRequest, DreamRunListResponse,
    DreamRunRestoreInfoResponse, DreamRunRestoreRequest, DreamRunStartRequest,
};

#[tauri::command]
pub async fn get_dream_config(app: tauri::AppHandle) -> Result<DreamConfigInfoResponse, String> {
    let cfg = dream::read_config(&app.services().db).await?;
    Ok(cfg.into())
}

#[tauri::command]
pub async fn set_dream_config(
    app: tauri::AppHandle,
    request: DreamConfigUpdateRequest,
) -> Result<DreamConfigInfoResponse, String> {
    let next = DreamConfig {
        enabled: request.enabled,
        model: request.model.0.map(|m| DreamModelSelection {
            provider_id: m.provider_id,
            model_id: m.model_id,
        }),
        cooldown_hours: request.cooldown_hours,
        min_turns: request.min_turns,
        daily_budget_usd: request.daily_budget_usd,
    };
    next.validate()?;
    let now = now_ms();
    app.services()
        .db
        .write({
            let cfg = next.clone();
            async move |tx| {
                dream::write_config(tx, &cfg, now)
                    .await
                    .map_err(meridian_core::db::sea::DbErr::Custom)
            }
        })
        .await
        .map_err(|e| e.to_string())?;
    Ok(next.into())
}

#[tauri::command]
pub async fn list_dream_runs(
    app: tauri::AppHandle,
    request: DreamRunListRequest,
) -> Result<DreamRunListResponse, String> {
    let scope_filter = match (request.scope.0, request.scope_id.0) {
        (Some(scope), Some(scope_id)) => Some((scope, scope_id)),
        (Some(scope @ (MemoryScope::ClientGlobal | MemoryScope::ChannelGlobal)), None) => {
            Some((scope, GLOBAL_SCOPE_ID.to_string()))
        }
        (None, None) => None,
        (Some(_), None) => return Err("scope_id is required when filtering by project or external_subject".into()),
        (None, Some(_)) => return Err("scope is required when scope_id is provided".into()),
    };
    // domain-default: optional dream run history page size when omitted by the caller
    let limit = request.limit.0.unwrap_or(20).clamp(1, 200);
    let rows = dream_ops::list_runs(
        &app.services().db,
        scope_filter.as_ref().map(|(s, id)| (*s, id.as_str())),
        limit,
    )
    .await
    .map_err(|e| e.to_string())?;
    Ok(rows.into_iter().map(Into::into).collect())
}

#[tauri::command]
pub async fn start_dream_run(
    app: tauri::AppHandle,
    request: DreamRunStartRequest,
) -> Result<DreamRunInfoResponse, String> {
    let scope_id = match request.scope {
        MemoryScope::ClientGlobal | MemoryScope::ChannelGlobal => GLOBAL_SCOPE_ID.to_string(),
        MemoryScope::Project | MemoryScope::ExternalSubject => {
            let trimmed = request.scope_id.trim();
            if trimmed.is_empty() {
                return Err("scope_id must not be empty".to_string());
            }
            trimmed.to_string()
        }
    };
    let dream = app.services().dream.clone();
    let run = Box::pin(dream.run_scope(request.scope, &scope_id, DreamTrigger::Manual)).await?;
    Ok(run.into())
}

#[tauri::command]
pub async fn restore_dream_run(
    app: tauri::AppHandle,
    request: DreamRunRestoreRequest,
) -> Result<DreamRunRestoreInfoResponse, String> {
    let run_id = request.run_id.trim().to_string();
    if run_id.is_empty() {
        return Err("run_id must not be empty".to_string());
    }
    let now = now_ms();
    let restored_count = app
        .services()
        .db
        .write({
            let run_id = run_id.clone();
            async move |tx| dream_ops::undo_pruned_memories(tx, &run_id, now).await
        })
        .await
        .map_err(|e| e.to_string())??;
    Ok(DreamRunRestoreInfoResponse { run_id, restored_count })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dream_requests_enforce_strict_closed_fields() {
        let req: DreamConfigUpdateRequest = serde_json::from_value(serde_json::json!({
            "enabled": true,
            "model": null,
            "cooldown_hours": 12,
            "min_turns": 5,
            "daily_budget_usd": "0.5",
        }))
        .unwrap();
        assert!(req.enabled);
        assert!(req.model.0.is_none());

        // Missing nullable field or extra field must fail.
        assert!(
            serde_json::from_value::<DreamConfigUpdateRequest>(serde_json::json!({
                "enabled": true,
                "cooldown_hours": 12,
                "min_turns": 5,
                "daily_budget_usd": "0.5",
            }))
            .is_err()
        );
        assert!(
            serde_json::from_value::<DreamRunStartRequest>(serde_json::json!({
                "scope": "project",
                "scope_id": "p1",
                "extra": 1,
            }))
            .is_err()
        );
    }
}
