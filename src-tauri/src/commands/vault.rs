//! Local-only IPC surface for database encryption status, Recovery Key backup,
//! and explicit plaintext database export (#57).
//!
//! Every command in this module is marked `local` in `command_table.rs` and
//! strictly refused over remote access: key material and decrypted database
//! exports never leave the host machine over a remote socket.

use std::path::Path;

use crate::ServicesExt;
use meridian_core::db::sea::cipher::{
    DbFileState, DbKey, export_encrypted_to_plaintext, inspect_db_file, sqlcipher_version,
};
use meridian_core::secrets::recovery::{dek_fingerprint, encode_recovery_key};
use meridian_core::secrets::vault_state::{
    VAULT_DB_FORMAT_SQLCIPHER4_RAWKEY_V1, mark_recovery_key_backed_up, read_vault_state,
};
use meridian_core::secrets::{VaultSlotKdfKind, VaultSlotSummary};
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

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct VaultStatusInfoResponse {
    pub db_encrypted: bool,
    pub format: String,
    pub cipher_version: String,
    pub dek_fingerprint: String,
    pub recovery_key_backed_up_at: Option<i64>,
    pub slots: Vec<VaultSlotInfoResponse>,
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

async fn build_vault_status(services: &meridian_core::services::Services) -> Result<VaultStatusInfoResponse, String> {
    let data_dir = &services.paths.data_dir;
    let db_path = data_dir.join("meridian.db");
    let db_encrypted = inspect_db_file(&db_path).map_err(|e| e.to_string())? == DbFileState::Encrypted;
    let cipher_version = sqlcipher_version().await?;
    let state = read_vault_state(data_dir).map_err(|e| e.to_string())?;
    let slots: Vec<VaultSlotInfoResponse> = services
        .secrets
        .list_vault_slots()
        .await
        .map_err(|e| e.to_string())?
        .into_iter()
        .map(Into::into)
        .collect();

    let (format, fingerprint, backed_up_at) = match state {
        Some(meta) => (meta.format, meta.dek_fingerprint, meta.recovery_key_backed_up_at),
        None => {
            let fp = match services.secrets.read_vault_dek().await.map_err(|e| e.to_string())? {
                Some(dek) => dek_fingerprint(&dek),
                None => String::new(),
            };
            (VAULT_DB_FORMAT_SQLCIPHER4_RAWKEY_V1.to_owned(), fp, None)
        }
    };

    Ok(VaultStatusInfoResponse {
        db_encrypted,
        format,
        cipher_version,
        dek_fingerprint: fingerprint,
        recovery_key_backed_up_at: backed_up_at,
        slots,
    })
}

#[tauri::command]
pub async fn get_vault_status(app: tauri::AppHandle) -> Result<VaultStatusInfoResponse, String> {
    let services = app.services();
    build_vault_status(&services).await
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
    build_vault_status(&services).await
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
    }
}
