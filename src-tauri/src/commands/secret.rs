use crate::ServicesExt;
use meridian_core::secrets::{SecretName, SecretScope};

pub use meridian_core::ipc::secret::{SecretDeleteRequest, SecretReadRequest, SecretUpsertRequest};

#[tauri::command]
pub async fn set_secret(app: tauri::AppHandle, request: SecretUpsertRequest) -> Result<(), String> {
    let services = app.services();
    let name = SecretName::new(request.key.as_str()).map_err(|e| e.to_string())?;
    services
        .secrets
        .set(&SecretScope::Global, &name, &request.value)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_secret(app: tauri::AppHandle, request: SecretReadRequest) -> Result<Option<String>, String> {
    let services = app.services();
    let name = SecretName::new(request.key.as_str()).map_err(|e| e.to_string())?;
    services
        .secrets
        .get(&SecretScope::Global, &name)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn delete_secret(app: tauri::AppHandle, request: SecretDeleteRequest) -> Result<bool, String> {
    let services = app.services();
    let name = SecretName::new(request.key.as_str()).map_err(|e| e.to_string())?;
    services
        .secrets
        .delete(&SecretScope::Global, &name)
        .await
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn secret_requests_accept_only_declared_keys_and_complete_objects() {
        assert!(serde_json::from_value::<SecretReadRequest>(json!({"key": "REMOTE_TOKEN"})).is_ok());
        assert!(serde_json::from_value::<SecretReadRequest>(json!({"key": "REMOTE_TOKEN", "legacy": true})).is_err());
        assert!(serde_json::from_value::<SecretReadRequest>(json!({"key": "MY_KEY"})).is_err());

        assert!(
            serde_json::from_value::<SecretUpsertRequest>(json!({
                "key": "REMOTE_TOKEN",
                "value": "token"
            }))
            .is_ok()
        );
        assert!(serde_json::from_value::<SecretUpsertRequest>(json!({"key": "REMOTE_TOKEN"})).is_err());
    }
}
