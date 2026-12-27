//! Local-only IPC surface for database encryption status, Recovery Key backup,
//! passphrase lock/unlock, auto-lock policy, Safe Mode recovery, and explicit
//! plaintext database export (#57).
//!
//! Every command in this module is marked `local` in `command_table.rs` and
//! strictly refused over remote access: key material and decrypted database
//! exports never leave the host machine over a remote socket.

use std::path::Path;

use crate::ServicesExt;
use crate::vault_session::{
    self, VaultLockReason, VaultSessionSnapshot, VaultSessionStateKind, activate_unlocked_services,
    bootstrap_for_shell, emit_vault_state_changed, publish_needs_recovery, rebind_unlocked_session_secrets,
    transition_lock,
};
use meridian_core::db::sea::cipher::{
    DbFileState, DbKey, export_encrypted_to_plaintext, inspect_db_file, sqlcipher_version, verify_encrypted_db,
};
use meridian_core::secrets::recovery::{decode_recovery_key, dek_fingerprint, encode_recovery_key};
use meridian_core::secrets::vault_state::{
    VAULT_DB_FORMAT_SQLCIPHER4_RAWKEY_V1, VaultLockPolicy, mark_recovery_key_backed_up, read_vault_state,
    update_vault_lock_policy as persist_vault_lock_policy,
};
use meridian_core::secrets::{
    VaultSlotKdfKind, VaultSlotSummary, inspect_vault_slots_on_disk, recover_vault_with_recovery_key as core_recover,
    unlock_vault_with_passphrase as core_unlock_with_passphrase,
};
use meridian_core::util::now_ms;

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum VaultSlotKdfKindResponse {
    KeyringHkdfSha256,
    PassphraseScrypt,
}

impl From<VaultSlotKdfKind> for VaultSlotKdfKindResponse {
    fn from(value: VaultSlotKdfKind) -> Self {
        match value {
            VaultSlotKdfKind::KeyringHkdfSha256 => Self::KeyringHkdfSha256,
            VaultSlotKdfKind::PassphraseScrypt => Self::PassphraseScrypt,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct VaultSlotInfoResponse {
    pub id: String,
    pub kdf_kind: VaultSlotKdfKindResponse,
}

impl From<VaultSlotSummary> for VaultSlotInfoResponse {
    fn from(value: VaultSlotSummary) -> Self {
        Self {
            id: value.id,
            kdf_kind: value.kdf_kind.into(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum VaultSessionStateKindResponse {
    Unlocked,
    Locked,
    NeedsRecovery,
}

impl From<VaultSessionStateKind> for VaultSessionStateKindResponse {
    fn from(value: VaultSessionStateKind) -> Self {
        match value {
            VaultSessionStateKind::Unlocked => Self::Unlocked,
            VaultSessionStateKind::Locked => Self::Locked,
            VaultSessionStateKind::NeedsRecovery => Self::NeedsRecovery,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct VaultStatusInfoResponse {
    pub session_state: VaultSessionStateKindResponse,
    pub lock_reason: Option<String>,
    pub recovery_reason: Option<String>,
    pub db_encrypted: bool,
    pub format: String,
    pub cipher_version: String,
    pub dek_fingerprint: String,
    pub recovery_key_backed_up_at: Option<i64>,
    pub slots: Vec<VaultSlotInfoResponse>,
    pub passphrase_enabled: bool,
    pub lock_on_startup: bool,
    pub idle_lock_minutes: Option<u32>,
    pub lock_on_suspend_or_screen_lock: bool,
    pub defer_idle_lock_during_active_turn: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct VaultRecoveryKeyResponse {
    pub recovery_key: String,
    pub dek_fingerprint: String,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct VaultRecoveryBackupConfirmRequest {
    pub confirmed_fingerprint: String,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct VaultDatabaseExportRequest {
    pub destination_path: String,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct VaultDatabaseExportResponse {
    pub destination_path: String,
    pub tables_verified: usize,
    pub total_rows_verified: u64,
    pub exported_bytes: u64,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct VaultPassphraseUnlockRequest {
    pub passphrase: String,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct VaultPassphraseSetRequest {
    pub new_passphrase: String,
    pub lock_on_startup: bool,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct VaultPassphraseChangeRequest {
    pub current_passphrase: String,
    pub new_passphrase: String,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct VaultPassphraseRemoveRequest {
    pub current_passphrase: String,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct VaultLockPolicyUpdateRequest {
    pub lock_on_startup: bool,
    pub idle_lock_minutes: Option<u32>,
    pub lock_on_suspend_or_screen_lock: bool,
    pub defer_idle_lock_during_active_turn: bool,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct VaultRecoveryUnlockRequest {
    pub recovery_key: String,
    pub new_passphrase: Option<String>,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct VaultVerifyRequest {
    pub recovery_key: String,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct VaultVerifyResponse {
    pub integrity_ok: bool,
    pub cipher_version: String,
    pub table_count: usize,
    pub dek_fingerprint: String,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct VaultRecoveryExportRequest {
    pub recovery_key: String,
    pub destination_path: String,
}

async fn build_vault_status_from_snapshot(snap: &VaultSessionSnapshot) -> Result<VaultStatusInfoResponse, String> {
    let data_dir = &snap.data_dir;
    let db_path = data_dir.join("meridian.db");
    let db_encrypted = inspect_db_file(&db_path).map_err(|e| e.to_string())? == DbFileState::Encrypted;
    let cipher_version = sqlcipher_version().await?;
    let state = read_vault_state(data_dir).ok().flatten();

    let slots: Vec<VaultSlotInfoResponse> = match &snap.services {
        Some(services) => services
            .secrets
            .list_vault_slots()
            .await
            .map_err(|e| e.to_string())?
            .into_iter()
            .map(Into::into)
            .collect(),
        None => inspect_vault_slots_on_disk(data_dir)
            .unwrap_or_default()
            .into_iter()
            .map(Into::into)
            .collect(),
    };

    let has_passphrase_slot = slots
        .iter()
        .any(|s| s.kdf_kind == VaultSlotKdfKindResponse::PassphraseScrypt);

    let (format, fingerprint, backed_up_at, policy) = match state {
        Some(meta) => (
            meta.format,
            meta.dek_fingerprint,
            meta.recovery_key_backed_up_at,
            meta.lock_policy,
        ),
        None => {
            let fp = match &snap.services {
                Some(services) => match services.secrets.read_vault_dek().await.map_err(|e| e.to_string())? {
                    Some(dek) => dek_fingerprint(&dek),
                    None => String::new(),
                },
                None => String::new(),
            };
            (
                VAULT_DB_FORMAT_SQLCIPHER4_RAWKEY_V1.to_owned(),
                fp,
                None,
                VaultLockPolicy::default(),
            )
        }
    };

    Ok(VaultStatusInfoResponse {
        session_state: snap.state.into(),
        lock_reason: snap.lock_reason.map(|r| r.as_str().to_owned()),
        recovery_reason: snap.recovery_reason.clone(),
        db_encrypted,
        format,
        cipher_version,
        dek_fingerprint: fingerprint,
        recovery_key_backed_up_at: backed_up_at,
        slots,
        passphrase_enabled: has_passphrase_slot || policy.passphrase_enabled,
        lock_on_startup: policy.lock_on_startup,
        idle_lock_minutes: policy.idle_lock_minutes,
        lock_on_suspend_or_screen_lock: policy.lock_on_suspend_or_screen_lock,
        defer_idle_lock_during_active_turn: policy.defer_idle_lock_during_active_turn,
    })
}

#[tauri::command]
pub async fn get_vault_status(_app: tauri::AppHandle) -> Result<VaultStatusInfoResponse, String> {
    let snap = vault_session::snapshot_blocking()?;
    build_vault_status_from_snapshot(&snap).await
}

#[tauri::command]
pub async fn read_vault_recovery_key(app: tauri::AppHandle) -> Result<VaultRecoveryKeyResponse, String> {
    let services = app.services();
    let dek = services
        .secrets
        .read_vault_dek()
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "encrypted vault has not been initialized yet".to_string())?;
    let recovery_key = encode_recovery_key(&dek);
    let fingerprint = dek_fingerprint(&dek);
    Ok(VaultRecoveryKeyResponse {
        recovery_key: recovery_key.as_str().to_owned(),
        dek_fingerprint: fingerprint,
    })
}

#[tauri::command]
pub async fn complete_vault_recovery_backup(
    app: tauri::AppHandle,
    request: VaultRecoveryBackupConfirmRequest,
) -> Result<VaultStatusInfoResponse, String> {
    let services = app.services();
    let dek = services
        .secrets
        .read_vault_dek()
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "encrypted vault has not been initialized yet".to_string())?;
    let expected = dek_fingerprint(&dek);
    if request.confirmed_fingerprint.trim() != expected {
        return Err("recovery key fingerprint does not match the active vault".into());
    }
    mark_recovery_key_backed_up(&services.paths.data_dir, expected, now_ms()).map_err(|e| e.to_string())?;
    let snap = vault_session::snapshot_blocking()?;
    build_vault_status_from_snapshot(&snap).await
}

#[tauri::command]
pub async fn export_vault_database(
    app: tauri::AppHandle,
    request: VaultDatabaseExportRequest,
) -> Result<VaultDatabaseExportResponse, String> {
    let destination = request.destination_path.trim().to_owned();
    if destination.is_empty() {
        return Err("destination_path must not be empty".into());
    }
    let services = app.services();
    let dek = services
        .secrets
        .read_vault_dek()
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "encrypted vault has not been initialized yet".to_string())?;
    let db_key = DbKey::from_master_dek(&dek)?;
    let db_path = services.paths.data_dir.join("meridian.db");
    let report = export_encrypted_to_plaintext(&db_path, &db_key, Path::new(&destination)).await?;
    Ok(VaultDatabaseExportResponse {
        destination_path: destination,
        tables_verified: report.tables_verified,
        total_rows_verified: report.total_rows_verified,
        exported_bytes: report.exported_bytes,
    })
}

#[tauri::command]
pub async fn close_vault_session(app: tauri::AppHandle) -> Result<VaultStatusInfoResponse, String> {
    let snap = vault_session::snapshot_blocking()?;
    let status = build_vault_status_from_snapshot(&snap).await?;
    if !status.passphrase_enabled {
        return Err("Set a local vault passphrase before locking Meridian.".into());
    }
    Box::pin(vault_session::lock_vault(&app, VaultLockReason::Manual)).await?;
    let after = vault_session::snapshot_blocking()?;
    build_vault_status_from_snapshot(&after).await
}

#[tauri::command]
pub async fn open_vault_with_passphrase(
    app: tauri::AppHandle,
    request: VaultPassphraseUnlockRequest,
) -> Result<VaultStatusInfoResponse, String> {
    let _transition = transition_lock().lock().await;
    let snap = vault_session::snapshot_blocking()?;
    if snap.state == VaultSessionStateKind::Unlocked {
        return build_vault_status_from_snapshot(&snap).await;
    }
    let data_dir = snap.data_dir.clone();
    let secrets = core_unlock_with_passphrase(data_dir.clone(), request.passphrase)
        .await
        .map_err(|e| e.to_string())?;
    let services = Box::pin(bootstrap_for_shell(&app, data_dir, Some(secrets))).await?;
    Box::pin(activate_unlocked_services(&app, services)).await?;
    let after = vault_session::snapshot_blocking()?;
    build_vault_status_from_snapshot(&after).await
}

#[tauri::command]
pub async fn set_vault_passphrase(
    app: tauri::AppHandle,
    request: VaultPassphraseSetRequest,
) -> Result<VaultStatusInfoResponse, String> {
    let services = app.services();
    let data_dir = services.paths.data_dir.clone();
    let dek = services
        .secrets
        .read_vault_dek()
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "encrypted vault has not been initialized yet".to_string())?;
    let fp = dek_fingerprint(&dek);
    let new_secrets = services
        .secrets
        .enable_passphrase_lock(&request.new_passphrase)
        .await
        .map_err(|e| e.to_string())?;

    let mut policy = read_vault_state(&data_dir)
        .ok()
        .flatten()
        .map(|s| s.lock_policy)
        .unwrap_or_default();
    policy.passphrase_enabled = true;
    policy.lock_on_startup = request.lock_on_startup;
    persist_vault_lock_policy(&data_dir, fp, policy).map_err(|e| e.to_string())?;

    Box::pin(rebind_unlocked_session_secrets(&app, new_secrets)).await?;
    let after = vault_session::snapshot_blocking()?;
    build_vault_status_from_snapshot(&after).await
}

#[tauri::command]
pub async fn update_vault_passphrase(
    app: tauri::AppHandle,
    request: VaultPassphraseChangeRequest,
) -> Result<VaultStatusInfoResponse, String> {
    let services = app.services();
    let new_secrets = services
        .secrets
        .change_passphrase(&request.current_passphrase, &request.new_passphrase)
        .await
        .map_err(|e| e.to_string())?;

    Box::pin(rebind_unlocked_session_secrets(&app, new_secrets)).await?;
    let after = vault_session::snapshot_blocking()?;
    build_vault_status_from_snapshot(&after).await
}

#[tauri::command]
pub async fn delete_vault_passphrase(
    app: tauri::AppHandle,
    request: VaultPassphraseRemoveRequest,
) -> Result<VaultStatusInfoResponse, String> {
    let services = app.services();
    let data_dir = services.paths.data_dir.clone();
    let dek = services
        .secrets
        .read_vault_dek()
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "encrypted vault has not been initialized yet".to_string())?;
    let fp = dek_fingerprint(&dek);
    let new_secrets = services
        .secrets
        .disable_passphrase_lock(&request.current_passphrase)
        .await
        .map_err(|e| e.to_string())?;

    let mut policy = read_vault_state(&data_dir)
        .ok()
        .flatten()
        .map(|s| s.lock_policy)
        .unwrap_or_default();
    policy.passphrase_enabled = false;
    policy.lock_on_startup = false;
    policy.idle_lock_minutes = None;
    policy.lock_on_suspend_or_screen_lock = false;
    persist_vault_lock_policy(&data_dir, fp, policy).map_err(|e| e.to_string())?;

    Box::pin(rebind_unlocked_session_secrets(&app, new_secrets)).await?;
    let after = vault_session::snapshot_blocking()?;
    build_vault_status_from_snapshot(&after).await
}

#[tauri::command]
pub async fn update_vault_lock_policy(
    app: tauri::AppHandle,
    request: VaultLockPolicyUpdateRequest,
) -> Result<VaultStatusInfoResponse, String> {
    let services = app.services();
    let data_dir = services.paths.data_dir.clone();
    let slots = services.secrets.list_vault_slots().await.map_err(|e| e.to_string())?;
    let passphrase_enabled = slots.iter().any(|s| s.kdf_kind == VaultSlotKdfKind::PassphraseScrypt);
    if !passphrase_enabled
        && (request.lock_on_startup || request.idle_lock_minutes.is_some() || request.lock_on_suspend_or_screen_lock)
    {
        return Err("Enable a local vault passphrase before configuring startup or auto-lock rules.".into());
    }

    let fp = read_vault_state(&data_dir)
        .ok()
        .flatten()
        .map(|s| s.dek_fingerprint)
        .unwrap_or_default();
    let policy = VaultLockPolicy {
        passphrase_enabled,
        lock_on_startup: request.lock_on_startup,
        idle_lock_minutes: request.idle_lock_minutes,
        lock_on_suspend_or_screen_lock: request.lock_on_suspend_or_screen_lock,
        defer_idle_lock_during_active_turn: request.defer_idle_lock_during_active_turn,
    };
    persist_vault_lock_policy(&data_dir, fp, policy).map_err(|e| e.to_string())?;
    let snap = vault_session::snapshot_blocking()?;
    build_vault_status_from_snapshot(&snap).await
}

#[tauri::command]
pub async fn restore_vault_with_recovery_key(
    app: tauri::AppHandle,
    request: VaultRecoveryUnlockRequest,
) -> Result<VaultStatusInfoResponse, String> {
    let _transition = transition_lock().lock().await;
    let snap = vault_session::snapshot_blocking()?;
    if snap.state == VaultSessionStateKind::Unlocked {
        return build_vault_status_from_snapshot(&snap).await;
    }
    let data_dir = snap.data_dir.clone();
    let new_passphrase = request
        .new_passphrase
        .map(|p| p.trim().to_owned())
        .filter(|p| !p.is_empty());

    let secrets = core_recover(data_dir.clone(), request.recovery_key, new_passphrase)
        .await
        .map_err(|e| e.to_string())?;

    match Box::pin(bootstrap_for_shell(&app, data_dir.clone(), Some(secrets))).await {
        Ok(services) => {
            Box::pin(activate_unlocked_services(&app, services)).await?;
            let after = vault_session::snapshot_blocking()?;
            build_vault_status_from_snapshot(&after).await
        }
        Err(err) => {
            publish_needs_recovery(data_dir, err.clone());
            emit_vault_state_changed(&app, VaultSessionStateKind::NeedsRecovery, None, Some(err.clone()));
            Err(err)
        }
    }
}

#[tauri::command]
pub async fn test_vault_database(
    _app: tauri::AppHandle,
    request: VaultVerifyRequest,
) -> Result<VaultVerifyResponse, String> {
    let snap = vault_session::snapshot_blocking()?;
    let dek = decode_recovery_key(&request.recovery_key).map_err(|e| e.to_string())?;
    let db_key = DbKey::from_master_dek(&dek)?;
    let db_path = snap.data_dir.join("meridian.db");
    let report = verify_encrypted_db(&db_path, &db_key).await?;
    Ok(VaultVerifyResponse {
        integrity_ok: report.integrity_ok,
        cipher_version: report.cipher_version,
        table_count: report.table_count,
        dek_fingerprint: dek_fingerprint(&dek),
    })
}

#[tauri::command]
pub async fn export_vault_database_with_recovery_key(
    _app: tauri::AppHandle,
    request: VaultRecoveryExportRequest,
) -> Result<VaultDatabaseExportResponse, String> {
    let destination = request.destination_path.trim().to_owned();
    if destination.is_empty() {
        return Err("destination_path must not be empty".into());
    }
    let snap = vault_session::snapshot_blocking()?;
    let dek = decode_recovery_key(&request.recovery_key).map_err(|e| e.to_string())?;
    let db_key = DbKey::from_master_dek(&dek)?;
    let db_path = snap.data_dir.join("meridian.db");
    let report = export_encrypted_to_plaintext(&db_path, &db_key, Path::new(&destination)).await?;
    Ok(VaultDatabaseExportResponse {
        destination_path: destination,
        tables_verified: report.tables_verified,
        total_rows_verified: report.total_rows_verified,
        exported_bytes: report.exported_bytes,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn vault_requests_reject_unknown_and_missing_fields() {
        assert!(
            serde_json::from_value::<VaultRecoveryBackupConfirmRequest>(json!({
                "confirmed_fingerprint": "AAAA-BBBB-CCCC-DDDD"
            }))
            .is_ok()
        );
        assert!(
            serde_json::from_value::<VaultRecoveryBackupConfirmRequest>(json!({
                "confirmed_fingerprint": "AAAA-BBBB-CCCC-DDDD",
                "extra": true
            }))
            .is_err()
        );
        assert!(
            serde_json::from_value::<VaultDatabaseExportRequest>(json!({
                "destination_path": "/tmp/export.db"
            }))
            .is_ok()
        );
        assert!(serde_json::from_value::<VaultDatabaseExportRequest>(json!({})).is_err());

        assert!(
            serde_json::from_value::<VaultPassphraseSetRequest>(json!({
                "new_passphrase": "my-secret-passphrase",
                "lock_on_startup": true
            }))
            .is_ok()
        );
        assert!(
            serde_json::from_value::<VaultPassphraseSetRequest>(json!({
                "new_passphrase": "my-secret-passphrase"
            }))
            .is_err()
        );
        assert!(
            serde_json::from_value::<VaultLockPolicyUpdateRequest>(json!({
                "lock_on_startup": true,
                "idle_lock_minutes": 15,
                "lock_on_suspend_or_screen_lock": true,
                "defer_idle_lock_during_active_turn": true
            }))
            .is_ok()
        );
        assert!(
            serde_json::from_value::<VaultRecoveryUnlockRequest>(json!({
                "recovery_key": "MRK1-AAAA",
                "new_passphrase": null
            }))
            .is_ok()
        );
    }
}
