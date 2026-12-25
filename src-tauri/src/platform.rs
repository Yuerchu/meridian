//! Platform detection and Android storage permission commands.
//! All commands are registered on every platform; non-Android builds return
//! inert values so the frontend can call them unconditionally.

#[derive(Clone, Copy, Default, serde::Serialize)]
pub struct WindowInsetsInfoResponse {
    pub top: f32,
    pub right: f32,
    pub bottom: f32,
    pub left: f32,
    pub ime_bottom: f32,
}

#[cfg(target_os = "android")]
#[derive(Clone, Copy, serde::Serialize)]
pub struct WindowInsetsEvent {
    pub top: f32,
    pub right: f32,
    pub bottom: f32,
    pub left: f32,
    pub ime_bottom: f32,
}

#[cfg(target_os = "android")]
impl From<WindowInsetsInfoResponse> for WindowInsetsEvent {
    fn from(insets: WindowInsetsInfoResponse) -> Self {
        Self {
            top: insets.top,
            right: insets.right,
            bottom: insets.bottom,
            left: insets.left,
            ime_bottom: insets.ime_bottom,
        }
    }
}

#[cfg(any(target_os = "android", test))]
use meridian_core::agent::file_access::SafRootEntry;

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SafRootInfoResponse {
    pub uri: String,
    pub display_name: String,
    pub virtual_prefix: String,
}

pub type SafRootListResponse = Vec<SafRootInfoResponse>;

#[cfg(any(target_os = "android", test))]
impl From<SafRootEntry> for SafRootInfoResponse {
    fn from(root: SafRootEntry) -> Self {
        Self {
            uri: root.uri,
            display_name: root.display_name,
            virtual_prefix: root.virtual_prefix,
        }
    }
}

#[cfg(any(target_os = "android", test))]
fn saf_root_list_response(roots: Vec<SafRootEntry>) -> SafRootListResponse {
    roots.into_iter().map(SafRootInfoResponse::from).collect()
}

#[derive(Clone, Copy, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PlatformInfoResponse {
    Android,
    Windows,
    Macos,
    Linux,
    Ios,
}

impl PlatformInfoResponse {
    pub fn current() -> Result<Self, String> {
        if cfg!(target_os = "android") {
            return Ok(Self::Android);
        }
        if cfg!(target_os = "windows") {
            return Ok(Self::Windows);
        }
        if cfg!(target_os = "macos") {
            return Ok(Self::Macos);
        }
        if cfg!(target_os = "linux") {
            return Ok(Self::Linux);
        }
        if cfg!(target_os = "ios") {
            return Ok(Self::Ios);
        }
        Err(format!("unsupported target OS `{}`", std::env::consts::OS))
    }
}

#[cfg(test)]
mod platform_info_tests {
    use super::PlatformInfoResponse;

    #[test]
    fn platform_values_use_the_closed_wire_vocabulary() {
        let cases = [
            (PlatformInfoResponse::Android, "android"),
            (PlatformInfoResponse::Windows, "windows"),
            (PlatformInfoResponse::Macos, "macos"),
            (PlatformInfoResponse::Linux, "linux"),
            (PlatformInfoResponse::Ios, "ios"),
        ];
        for (value, expected) in cases {
            assert_eq!(serde_json::to_value(value).unwrap(), expected);
        }
    }
}

#[cfg(test)]
mod saf_root_response_tests {
    use super::{SafRootEntry, SafRootInfoResponse, saf_root_list_response};

    #[test]
    fn persisted_roots_are_explicitly_mapped_to_the_ipc_contract() {
        let response = saf_root_list_response(vec![SafRootEntry {
            uri: "content://tree/documents".to_string(),
            display_name: "Documents".to_string(),
            virtual_prefix: "/saf/Documents".to_string(),
        }]);

        assert_eq!(
            response,
            vec![SafRootInfoResponse {
                uri: "content://tree/documents".to_string(),
                display_name: "Documents".to_string(),
                virtual_prefix: "/saf/Documents".to_string(),
            }]
        );
        assert_eq!(
            serde_json::to_value(response).unwrap(),
            serde_json::json!([{
                "uri": "content://tree/documents",
                "display_name": "Documents",
                "virtual_prefix": "/saf/Documents",
            }])
        );
    }

    #[test]
    fn saf_root_response_rejects_unknown_fields() {
        assert!(
            serde_json::from_value::<SafRootInfoResponse>(serde_json::json!({
                "uri": "content://tree/documents",
                "display_name": "Documents",
                "virtual_prefix": "/saf/Documents",
                "legacy_path": "/storage/emulated/0/Documents",
            }))
            .is_err()
        );
    }

    #[test]
    fn android_permission_target_and_response_enforce_strict_wire_contract() {
        use super::{
            AndroidPermissionSettingsOpenRequest, AndroidPermissionTarget, AndroidPermissionsInfoResponse,
            PhoneUseBackend, PhoneUseConfigUpdateRequest,
        };

        for (target, expected) in [
            (AndroidPermissionTarget::Accessibility, "accessibility"),
            (AndroidPermissionTarget::Notifications, "notifications"),
            (AndroidPermissionTarget::PromotedNotifications, "promoted_notifications"),
            (AndroidPermissionTarget::ManageStorage, "manage_storage"),
            (AndroidPermissionTarget::AppDetails, "app_details"),
            (AndroidPermissionTarget::ShizukuApp, "shizuku_app"),
            (AndroidPermissionTarget::DefaultAssistant, "default_assistant"),
        ] {
            assert_eq!(target.as_str(), expected);
            assert_eq!(serde_json::to_value(target).unwrap(), expected);
        }

        for (backend, expected) in [
            (PhoneUseBackend::Accessibility, "accessibility"),
            (PhoneUseBackend::Shizuku, "shizuku"),
            (PhoneUseBackend::Root, "root"),
        ] {
            assert_eq!(backend.as_str(), expected);
            assert_eq!(serde_json::to_value(backend).unwrap(), expected);
        }

        assert!(
            serde_json::from_value::<AndroidPermissionSettingsOpenRequest>(serde_json::json!({
                "target": "shizuku_legacy"
            }))
            .is_err()
        );
        assert!(
            serde_json::from_value::<AndroidPermissionSettingsOpenRequest>(serde_json::json!({
                "target": "accessibility",
                "extra": true
            }))
            .is_err()
        );
        assert!(
            serde_json::from_value::<PhoneUseConfigUpdateRequest>(serde_json::json!({
                "backend": "adb_magic",
                "virtual_display_enabled": false
            }))
            .is_err()
        );

        let parsed: AndroidPermissionsInfoResponse = serde_json::from_value(serde_json::json!({
            "accessibility_enabled": true,
            "media_projection_active": false,
            "notifications_granted": true,
            "promoted_notifications_granted": true,
            "manage_storage_granted": false,
            "microphone_granted": true,
            "camera_granted": false,
            "api_level": 36,
            "shizuku_installed": true,
            "shizuku_running": true,
            "shizuku_granted": true,
            "shizuku_uid": 2000,
            "root_granted": null,
            "phone_use_backend": "shizuku",
            "virtual_display_enabled": true,
            "default_assistant_granted": true
        }))
        .unwrap();
        assert!(parsed.accessibility_enabled);
        assert!(parsed.default_assistant_granted);
        assert_eq!(parsed.api_level, 36);
        assert_eq!(parsed.shizuku_uid, Some(2000));
        assert_eq!(parsed.phone_use_backend, PhoneUseBackend::Shizuku);
        assert!(parsed.virtual_display_enabled);

        assert!(
            serde_json::from_value::<AndroidPermissionsInfoResponse>(serde_json::json!({
                "accessibility_enabled": true,
                "media_projection_active": false,
                "notifications_granted": true,
                "promoted_notifications_granted": true,
                "manage_storage_granted": false,
                "microphone_granted": true,
                "camera_granted": false,
                "api_level": 36,
                "shizuku_installed": false,
                "shizuku_running": false,
                "shizuku_granted": false,
                "shizuku_uid": null,
                "root_granted": null,
                "phone_use_backend": "accessibility",
                "virtual_display_enabled": false,
                "default_assistant_granted": false,
                "unexpected": 1
            }))
            .is_err()
        );
    }
}

#[cfg(target_os = "android")]
async fn load_saf_roots(db: &meridian_core::db::sea::cap::Db) -> Result<Vec<SafRootEntry>, String> {
    let json = meridian_core::db::sea::ops::preference::get(db, "android.saf_roots")
        .await
        .map_err(|e| e.to_string())?;
    match json {
        Some(j) => serde_json::from_str(&j).map_err(|e| format!("corrupt saf_roots: {e}")),
        None => Ok(Vec::new()),
    }
}

#[cfg(target_os = "android")]
async fn save_saf_roots(db: &meridian_core::db::sea::cap::Db, roots: &[SafRootEntry]) -> Result<(), String> {
    let json = serde_json::to_string(roots).map_err(|e| e.to_string())?;
    db.write(async |tx| {
        meridian_core::db::sea::ops::preference::set(tx, "android.saf_roots", &json, meridian_core::util::now_ms())
            .await
    })
    .await
    .map_err(|e| e.to_string())
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PhoneUseBackend {
    #[default]
    Accessibility,
    Shizuku,
    Root,
}

impl PhoneUseBackend {
    #[cfg(any(target_os = "android", test))]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Accessibility => "accessibility",
            Self::Shizuku => "shizuku",
            Self::Root => "root",
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AndroidPermissionsInfoResponse {
    pub accessibility_enabled: bool,
    pub media_projection_active: bool,
    pub notifications_granted: bool,
    pub promoted_notifications_granted: bool,
    pub manage_storage_granted: bool,
    pub microphone_granted: bool,
    pub camera_granted: bool,
    pub api_level: u32,
    pub shizuku_installed: bool,
    pub shizuku_running: bool,
    pub shizuku_granted: bool,
    pub shizuku_uid: Option<i32>,
    pub root_granted: Option<bool>,
    pub phone_use_backend: PhoneUseBackend,
    pub virtual_display_enabled: bool,
    pub default_assistant_granted: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AndroidPermissionTarget {
    Accessibility,
    Notifications,
    PromotedNotifications,
    ManageStorage,
    AppDetails,
    ShizukuApp,
    DefaultAssistant,
}

impl AndroidPermissionTarget {
    #[cfg(any(target_os = "android", test))]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Accessibility => "accessibility",
            Self::Notifications => "notifications",
            Self::PromotedNotifications => "promoted_notifications",
            Self::ManageStorage => "manage_storage",
            Self::AppDetails => "app_details",
            Self::ShizukuApp => "shizuku_app",
            Self::DefaultAssistant => "default_assistant",
        }
    }
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AndroidPermissionSettingsOpenRequest {
    pub target: AndroidPermissionTarget,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PhoneUseConfigUpdateRequest {
    pub backend: PhoneUseBackend,
    pub virtual_display_enabled: bool,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FileNameResolveRequest {
    pub path: String,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SafRootDeleteRequest {
    pub uri: String,
}

#[tauri::command]
pub fn get_platform(_app: tauri::AppHandle) -> Result<PlatformInfoResponse, String> {
    PlatformInfoResponse::current()
}

#[tauri::command]
pub fn get_window_insets() -> Result<WindowInsetsInfoResponse, String> {
    #[cfg(target_os = "android")]
    {
        Ok(crate::android_bridge::current_insets())
    }
    #[cfg(not(target_os = "android"))]
    {
        Ok(WindowInsetsInfoResponse::default())
    }
}

/// Live single-source-of-truth snapshot of OS/session permissions on Android.
#[tauri::command]
pub fn get_android_permissions() -> Result<AndroidPermissionsInfoResponse, String> {
    #[cfg(target_os = "android")]
    {
        crate::phone_bridge::get_permissions()
    }
    #[cfg(not(target_os = "android"))]
    {
        Ok(AndroidPermissionsInfoResponse::default())
    }
}

/// Open the exact Android system settings page for a permission so the user
/// can grant or revoke it directly at the OS single source of truth.
#[tauri::command]
pub fn open_android_permission_settings(request: AndroidPermissionSettingsOpenRequest) -> Result<(), String> {
    let AndroidPermissionSettingsOpenRequest { target } = request;
    #[cfg(target_os = "android")]
    {
        crate::phone_bridge::open_permission_settings(target)
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = target;
        Err("only available on Android".to_string())
    }
}

/// Request an Android MediaProjection session for fallback screenshots (e.g.
/// apps that blank AccessibilityService screenshots). Returns true if granted.
#[tauri::command]
pub async fn start_media_projection() -> Result<bool, String> {
    #[cfg(target_os = "android")]
    {
        crate::phone_bridge::request_media_projection().await
    }
    #[cfg(not(target_os = "android"))]
    {
        Err("only available on Android".to_string())
    }
}

/// Immediately stop and revoke the active Android MediaProjection session.
#[tauri::command]
pub fn stop_media_projection() -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        crate::phone_bridge::stop_media_projection()
    }
    #[cfg(not(target_os = "android"))]
    {
        Err("only available on Android".to_string())
    }
}

/// Request Shizuku permission via Shizuku's system-style authorization dialog.
#[tauri::command]
pub async fn start_shizuku_authorization() -> Result<bool, String> {
    #[cfg(target_os = "android")]
    {
        crate::phone_bridge::request_shizuku_authorization().await
    }
    #[cfg(not(target_os = "android"))]
    {
        Err("only available on Android".to_string())
    }
}

/// Explicitly probe Root (`su -c id`) after user confirmation. Never invoked
/// silently on startup.
#[tauri::command]
pub async fn test_root_access() -> Result<bool, String> {
    #[cfg(target_os = "android")]
    {
        crate::phone_bridge::test_root_access().await
    }
    #[cfg(not(target_os = "android"))]
    {
        Err("only available on Android".to_string())
    }
}

/// Persist the active Phone Use driver backend and hidden VirtualDisplay mode
/// after verifying prerequisite grants.
#[tauri::command]
pub fn set_phone_use_config(request: PhoneUseConfigUpdateRequest) -> Result<AndroidPermissionsInfoResponse, String> {
    let PhoneUseConfigUpdateRequest {
        backend,
        virtual_display_enabled,
    } = request;
    #[cfg(target_os = "android")]
    {
        crate::phone_bridge::set_phone_use_config(backend, virtual_display_enabled)
    }
    #[cfg(not(target_os = "android"))]
    {
        let (_, _) = (backend, virtual_display_enabled);
        Err("only available on Android".to_string())
    }
}

/// Whether MANAGE_EXTERNAL_STORAGE ("All files access") is currently granted by the system.
#[tauri::command]
pub fn get_manage_storage_status() -> Result<bool, String> {
    #[cfg(target_os = "android")]
    {
        meridian_core::android_bridge::is_manage_storage_granted()
    }
    #[cfg(not(target_os = "android"))]
    {
        Ok(false)
    }
}

/// Open the system settings page where the user can grant "All files access".
#[tauri::command]
pub fn open_manage_storage_settings() -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        meridian_core::android_bridge::open_manage_storage_settings()
    }
    #[cfg(not(target_os = "android"))]
    {
        Err("only available on Android".to_string())
    }
}

/// Show the system directory picker, persist the grant, and store the new
/// root in preferences. Returns the updated list of authorized directories.
#[tauri::command]
pub async fn select_saf_directory(app: tauri::AppHandle) -> Result<SafRootListResponse, String> {
    #[cfg(target_os = "android")]
    {
        use crate::ServicesExt;
        let Some((uri, display_name)) = meridian_core::android_bridge::pick_directory().await? else {
            // user cancelled; return the unchanged list
            let db = app.services().db.clone();
            return load_saf_roots(&db).await.map(saf_root_list_response);
        };

        let db = app.services().db.clone();
        let mut roots = load_saf_roots(&db).await?;
        if roots.iter().any(|r| r.uri == uri) {
            return Ok(saf_root_list_response(roots));
        }

        let safe_name: String = display_name
            .chars()
            .map(|c| if c == '/' || c == '\\' { '_' } else { c })
            .collect();
        let base = format!("/saf/{safe_name}");
        let mut prefix = base.clone();
        let mut n = 2;
        while roots.iter().any(|r| r.virtual_prefix == prefix) {
            prefix = format!("{base}-{n}");
            n += 1;
        }

        roots.push(SafRootEntry {
            uri,
            display_name,
            virtual_prefix: prefix,
        });
        save_saf_roots(&db, &roots).await?;
        Ok(saf_root_list_response(roots))
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        Err("only available on Android".to_string())
    }
}

/// List authorized SAF directories.
#[tauri::command]
pub async fn list_saf_roots(app: tauri::AppHandle) -> Result<SafRootListResponse, String> {
    #[cfg(target_os = "android")]
    {
        use crate::ServicesExt;
        let db = app.services().db.clone();
        load_saf_roots(&db).await.map(saf_root_list_response)
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        Ok(Vec::new())
    }
}

/// Launch the device camera to take a photo. Returns the content:// URI of the
/// captured image, or None if the user cancelled.
#[tauri::command]
pub async fn select_camera_photo() -> Result<Option<String>, String> {
    #[cfg(target_os = "android")]
    {
        meridian_core::android_bridge::take_photo().await
    }
    #[cfg(not(target_os = "android"))]
    {
        Err("only available on Android".to_string())
    }
}

/// Launch the system photo picker. Returns the content:// URI of the selected
/// image, or None if the user cancelled.
#[tauri::command]
pub async fn select_gallery_image() -> Result<Option<String>, String> {
    #[cfg(target_os = "android")]
    {
        meridian_core::android_bridge::pick_gallery().await
    }
    #[cfg(not(target_os = "android"))]
    {
        Err("only available on Android".to_string())
    }
}

/// Resolve the display name of a file path or content:// URI.
/// On Android, content:// URIs are resolved via the ContentResolver.
#[tauri::command]
pub async fn resolve_file_name(request: FileNameResolveRequest) -> Result<String, String> {
    let FileNameResolveRequest { path } = request;
    #[cfg(target_os = "android")]
    {
        if path.starts_with("content://") {
            let stat = meridian_core::android_bridge::content_stat(&path).await?;
            return Ok(stat.name.unwrap_or_else(|| "file".to_string()));
        }
    }
    Ok(std::path::Path::new(&path)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("file")
        .to_string())
}

/// Remove an authorized SAF directory and release its persisted grant.
#[tauri::command]
pub async fn delete_saf_root(
    app: tauri::AppHandle,
    request: SafRootDeleteRequest,
) -> Result<SafRootListResponse, String> {
    let SafRootDeleteRequest { uri } = request;
    #[cfg(target_os = "android")]
    {
        use crate::ServicesExt;
        let db = app.services().db.clone();
        let mut roots = load_saf_roots(&db).await?;
        roots.retain(|r| r.uri != uri);
        save_saf_roots(&db, &roots).await?;
        // Best-effort: the grant may already be gone (e.g. directory deleted)
        let _ = meridian_core::android_bridge::release_persisted_uri(&uri);
        Ok(saf_root_list_response(roots))
    }
    #[cfg(not(target_os = "android"))]
    {
        let (_, _) = (app, uri);
        Err("only available on Android".to_string())
    }
}
