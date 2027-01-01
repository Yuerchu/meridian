//! Tauri IPC commands for multi-domain image & video generation (`Studio` and
//! gallery operations).
//!
//! All commands accept a single strict `#[serde(deny_unknown_fields)]` request
//! object and route every asset export through `meridian-core`'s
//! [`ExportWatermarkPolicy`] / `MediaCompliancePort`.

use base64::Engine;
use meridian_core::db::entity::media_generation::MediaGenerationSource;
use meridian_core::media::{
    ExportWatermarkMode, ExportWatermarkPolicy, MediaGenerationJobSpec, MediaGenerationParams, MediaReference,
};

use crate::ServicesExt;

pub use meridian_core::ipc::media_gen::{
    MediaGenerationCancelRequest, MediaGenerationCreateRequest, MediaGenerationDeleteRequest,
    MediaGenerationExportRequest, MediaGenerationExportResponse, MediaGenerationInfoResponse,
    MediaGenerationListRequest, MediaGenerationListResponse, MediaGenerationReadRequest,
};

#[tauri::command]
pub async fn create_media_generation(
    app: tauri::AppHandle,
    request: MediaGenerationCreateRequest,
) -> Result<MediaGenerationInfoResponse, String> {
    let runner = &app.services().media_runner;

    let mut reference_images = Vec::with_capacity(request.reference_images.len());
    for item in request.reference_images {
        if let Some(gen_id) = item.existing_generation_id.0 {
            let idx = item.existing_asset_index.0.unwrap_or(0) as usize;
            let existing = runner
                .get(&gen_id)
                .await?
                .ok_or_else(|| format!("referenced generation `{gen_id}` not found"))?;
            let asset = existing
                .assets
                .get(idx)
                .ok_or_else(|| format!("referenced asset index {idx} out of range for `{gen_id}`"))?;
            let abs_path = runner.store().resolve_relative(&asset.relative_path)?;
            let bytes = tokio::fs::read(&abs_path)
                .await
                .map_err(|err| format!("failed to read referenced clean original: {err}"))?;
            reference_images.push(MediaReference {
                mime_type: asset.mime_type.clone(),
                bytes,
                role: item.role,
            });
        } else if let Some(b64) = item.base64_data.0 {
            let raw = b64.split_once(",").map(|(_, data)| data).unwrap_or(b64.as_str()).trim();
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(raw)
                .map_err(|err| format!("invalid base64 reference image: {err}"))?;
            reference_images.push(MediaReference {
                mime_type: item.mime_type,
                bytes,
                role: item.role,
            });
        } else {
            return Err("reference image must specify either base64_data or existing_generation_id".into());
        }
    }

    let spec = MediaGenerationJobSpec {
        domain: request.capability_domain,
        logical_model_id: request.logical_model_id.0,
        prompt: request.prompt,
        reference_images,
        params: MediaGenerationParams {
            aspect_ratio: request.aspect_ratio.0,
            size: request.size.0,
            quality: request.quality.0,
            count: request.count.0,
            resolution: request.resolution.0,
            duration_seconds: request.duration_seconds.0,
            seed: request.seed.0.map(Into::into),
            generate_audio: request.generate_audio.0,
        },
        source: MediaGenerationSource::Studio,
        conversation_id: request.conversation_id.0,
    };

    let record = runner.submit_background(spec).await?;
    record.try_into()
}

#[tauri::command]
pub async fn list_media_generations(
    app: tauri::AppHandle,
    request: MediaGenerationListRequest,
) -> Result<MediaGenerationListResponse, String> {
    // domain-default: Studio gallery pagination size when caller omits explicit page size.
    let limit = request.limit.0.unwrap_or(50).min(200);
    let offset = request.offset.0.unwrap_or(0);
    let rows = app
        .services()
        .media_runner
        .list(request.capability_domain.0, limit, offset)
        .await?;
    rows.into_iter().map(TryInto::try_into).collect()
}

#[tauri::command]
pub async fn get_media_generation(
    app: tauri::AppHandle,
    request: MediaGenerationReadRequest,
) -> Result<Option<MediaGenerationInfoResponse>, String> {
    let row = app.services().media_runner.get(&request.id).await?;
    row.map(TryInto::try_into).transpose()
}

#[tauri::command]
pub async fn cancel_media_generation(
    app: tauri::AppHandle,
    request: MediaGenerationCancelRequest,
) -> Result<bool, String> {
    app.services().media_runner.cancel(&request.id).await
}

#[tauri::command]
pub async fn delete_media_generation(
    app: tauri::AppHandle,
    request: MediaGenerationDeleteRequest,
) -> Result<bool, String> {
    app.services().media_runner.delete(&request.id).await
}

#[tauri::command]
pub async fn export_media_generation(
    app: tauri::AppHandle,
    request: MediaGenerationExportRequest,
) -> Result<MediaGenerationExportResponse, String> {
    let (bytes, asset) = app
        .services()
        .media_runner
        .export_asset(
            &request.id,
            request.asset_index as usize,
            ExportWatermarkPolicy {
                mode: ExportWatermarkMode::CleanOriginal,
            },
        )
        .await?;

    let bytes_len = bytes.len() as u64;
    if let Some(dest) = request.destination_path.0.filter(|p| !p.trim().is_empty()) {
        tokio::fs::write(&dest, &bytes)
            .await
            .map_err(|err| format!("failed to write exported media to `{dest}`: {err}"))?;
        Ok(MediaGenerationExportResponse {
            generation_id: request.id,
            asset_index: request.asset_index,
            mime_type: asset.mime_type,
            bytes_len,
            produce_id: asset.produce_id,
            written_path: Some(dest),
            base64_data: None,
        })
    } else {
        let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
        Ok(MediaGenerationExportResponse {
            generation_id: request.id,
            asset_index: request.asset_index,
            mime_type: asset.mime_type,
            bytes_len,
            produce_id: asset.produce_id,
            written_path: None,
            base64_data: Some(encoded),
        })
    }
}
