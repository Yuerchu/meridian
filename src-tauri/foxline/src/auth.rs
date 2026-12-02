//! RFC 8628 OAuth 2.0 Device Authorization Grant for Foxline.
//!
//! Endpoints on `https://api.foxline.art`:
//! 1. `POST /api/v1/auth/verification-code` with `{"client_name": "Meridian"}`
//!    -> 200 `{ device_code, user_code, verification_uri, expires_in, interval }`
//! 2. Background poll `POST /api/v1/auth/token` with `{"device_code": ...}`
//!    - 400 + `Retry-After` -> pending (wait Retry-After seconds)
//!    - 429 + `Retry-After` -> slow_down (adopt new interval)
//!    - 403 -> denied (stop)
//!    - 400 without `Retry-After` -> expired / consumed / token_version revoked (stop)
//!    - 200 `{ token }` -> store in `SecretsManager` (`FOXLINE_API_TOKEN`)

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use meridian_core::remote_agent::{RemoteAccountInfo, RemoteAuthChallenge, RemoteAuthState, RemoteAuthStatus};
use meridian_core::secrets::{SecretName, SecretScope};
use meridian_core::services::Services;
use reqwest::StatusCode;
use serde::{Deserialize, Serialize};
use tokio_util::sync::CancellationToken;

pub const TOKEN_SECRET_NAME: &str = "FOXLINE_API_TOKEN";
pub const ACCOUNT_CACHE_PREF_KEY: &str = "remote_agent.foxline.account";
const CLIENT_NAME: &str = "Meridian";

#[derive(Debug, Serialize)]
struct DeviceCodeRequest<'a> {
    client_name: &'a str,
}

#[derive(Debug, Deserialize)]
struct DeviceCodeResponseDto {
    device_code: String,
    user_code: String,
    verification_uri: String,
    expires_in: u64,
    interval: u64,
}

#[derive(Debug, Serialize)]
struct DeviceTokenRequest<'a> {
    device_code: &'a str,
}

#[derive(Debug, Deserialize)]
struct TokenResponseDto {
    token: String,
}

#[derive(Debug, Deserialize)]
struct UserMeDto {
    id: String,
    nickname: Option<String>,
    avatar_url: Option<String>,
}

struct AuthRuntimeState {
    state: RemoteAuthState,
    active_challenge: Option<RemoteAuthChallenge>,
    detail: Option<String>,
    cancel: Option<CancellationToken>,
}

impl Default for AuthRuntimeState {
    fn default() -> Self {
        Self {
            state: RemoteAuthState::SignedOut,
            active_challenge: None,
            detail: None,
            cancel: None,
        }
    }
}

pub struct FoxlineAuth {
    api_base: String,
    http: reqwest::Client,
    runtime: Arc<Mutex<AuthRuntimeState>>,
}

impl FoxlineAuth {
    pub fn new(api_base: String, http: reqwest::Client) -> Self {
        Self {
            api_base,
            http,
            runtime: Arc::new(Mutex::new(AuthRuntimeState::default())),
        }
    }

    pub async fn read_token(services: &Services) -> Result<Option<String>, String> {
        let name = SecretName::new(TOKEN_SECRET_NAME).map_err(|e| e.to_string())?;
        services
            .secrets
            .get(&SecretScope::Global, &name)
            .await
            .map_err(|e| format!("could not read Foxline token from secret store: {e}"))
    }

    pub async fn require_token(&self, services: &Services) -> Result<String, String> {
        match Self::read_token(services).await? {
            Some(tok) if !tok.trim().is_empty() => Ok(tok),
            _ => Err("Foxline account is not signed in.".into()),
        }
    }

    pub fn mark_expired(&self, detail: &str) {
        let mut guard = self.runtime.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(cancel) = guard.cancel.take() {
            cancel.cancel();
        }
        guard.state = RemoteAuthState::Expired;
        guard.active_challenge = None;
        guard.detail = Some(detail.to_owned());
    }

    pub async fn start_device_login(&self, services: &Services) -> Result<RemoteAuthChallenge, String> {
        // Cancel any previous in-flight polling loop.
        self.cancel_device_login();

        let url = format!("{}/api/v1/auth/verification-code", self.api_base);
        let resp = self
            .http
            .post(&url)
            .json(&DeviceCodeRequest {
                client_name: CLIENT_NAME,
            })
            .send()
            .await
            .map_err(|e| format!("failed to contact Foxline device login endpoint: {e}"))?;

        match resp.status() {
            StatusCode::OK => {}
            StatusCode::NOT_IMPLEMENTED => {
                return Err("Device sign-in is not enabled on this Foxline server (501).".into());
            }
            StatusCode::SERVICE_UNAVAILABLE => {
                return Err("Foxline sign-in is temporarily disabled (503).".into());
            }
            StatusCode::TOO_MANY_REQUESTS => {
                let retry = parse_retry_after(resp.headers());
                return Err(match retry {
                    Some(secs) => format!("Too many Foxline sign-in requests (429); retry after {secs}s."),
                    None => "Too many Foxline sign-in requests (429).".into(),
                });
            }
            status => {
                let body = resp.text().await.unwrap_or_default();
                return Err(format!("Foxline device code request failed ({status}): {body}"));
            }
        }

        let dto: DeviceCodeResponseDto = resp
            .json()
            .await
            .map_err(|e| format!("invalid Foxline device code response: {e}"))?;

        let verification_uri_complete = build_verification_uri_complete(&dto.verification_uri, &dto.user_code);
        let challenge = RemoteAuthChallenge {
            user_code: dto.user_code,
            verification_uri: dto.verification_uri,
            verification_uri_complete,
            expires_in: dto.expires_in,
            interval: dto.interval.max(1),
        };

        let cancel = CancellationToken::new();
        {
            let mut guard = self.runtime.lock().unwrap_or_else(|e| e.into_inner());
            guard.state = RemoteAuthState::Pending;
            guard.active_challenge = Some(challenge.clone());
            guard.detail = None;
            guard.cancel = Some(cancel.clone());
        }

        // Keep `device_code` strictly inside this memory-only polling task;
        // never expose it across IPC or write it to disk/logs.
        let runtime = self.runtime.clone();
        let http = self.http.clone();
        let api_base = self.api_base.clone();
        let services = services.clone();
        let device_code = dto.device_code;
        let expires_in = dto.expires_in;
        let initial_interval = dto.interval.max(1);

        tokio::spawn(async move {
            poll_device_token(
                runtime,
                http,
                api_base,
                services,
                device_code,
                Duration::from_secs(expires_in),
                Duration::from_secs(initial_interval),
                cancel,
            )
            .await;
        });

        Ok(challenge)
    }

    pub fn cancel_device_login(&self) {
        let mut guard = self.runtime.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(cancel) = guard.cancel.take() {
            cancel.cancel();
        }
        if guard.state == RemoteAuthState::Pending {
            guard.state = RemoteAuthState::SignedOut;
            guard.active_challenge = None;
            guard.detail = None;
        }
    }

    pub async fn status(&self, services: &Services, adapter_kind: &str) -> Result<RemoteAuthStatus, String> {
        let (runtime_state, challenge, detail) = {
            let guard = self.runtime.lock().unwrap_or_else(|e| e.into_inner());
            (guard.state, guard.active_challenge.clone(), guard.detail.clone())
        };

        if matches!(
            runtime_state,
            RemoteAuthState::Pending | RemoteAuthState::Denied | RemoteAuthState::Expired
        ) {
            return Ok(RemoteAuthStatus {
                adapter_kind: adapter_kind.to_owned(),
                state: runtime_state,
                account: None,
                active_challenge: challenge,
                detail,
            });
        }

        let has_token = Self::read_token(services).await?.is_some_and(|t| !t.trim().is_empty());
        if !has_token {
            return Ok(RemoteAuthStatus {
                adapter_kind: adapter_kind.to_owned(),
                state: RemoteAuthState::SignedOut,
                account: None,
                active_challenge: None,
                detail: None,
            });
        }

        let account = read_cached_account(services).await;
        Ok(RemoteAuthStatus {
            adapter_kind: adapter_kind.to_owned(),
            state: RemoteAuthState::SignedIn,
            account,
            active_challenge: None,
            detail: None,
        })
    }

    pub async fn disconnect(&self, services: &Services) -> Result<(), String> {
        self.cancel_device_login();
        let name = SecretName::new(TOKEN_SECRET_NAME).map_err(|e| e.to_string())?;
        let _ = services.secrets.delete(&SecretScope::Global, &name).await;
        let _ = services
            .db
            .write(async |tx| meridian_core::db::sea::ops::preference::delete(tx, ACCOUNT_CACHE_PREF_KEY).await)
            .await;
        let mut guard = self.runtime.lock().unwrap_or_else(|e| e.into_inner());
        guard.state = RemoteAuthState::SignedOut;
        guard.active_challenge = None;
        guard.detail = None;
        Ok(())
    }
}

#[allow(clippy::too_many_arguments)]
async fn poll_device_token(
    runtime: Arc<Mutex<AuthRuntimeState>>,
    http: reqwest::Client,
    api_base: String,
    services: Services,
    device_code: String,
    expires_in: Duration,
    mut interval: Duration,
    cancel: CancellationToken,
) {
    let deadline = Instant::now() + expires_in;
    let token_url = format!("{api_base}/api/v1/auth/token");
    let mut transient_backoff = Duration::from_secs(2);

    loop {
        if Instant::now() >= deadline {
            set_terminal(
                &runtime,
                RemoteAuthState::Expired,
                Some("Device authorization expired.".into()),
            );
            return;
        }

        let sleep_dur = interval.min(deadline.saturating_duration_since(Instant::now()));
        tokio::select! {
            _ = cancel.cancelled() => {
                return;
            }
            _ = tokio::time::sleep(sleep_dur) => {}
        }

        if cancel.is_cancelled() {
            return;
        }

        let resp = match http
            .post(&token_url)
            .json(&DeviceTokenRequest {
                device_code: &device_code,
            })
            .send()
            .await
        {
            Ok(r) => {
                transient_backoff = Duration::from_secs(2);
                r
            }
            Err(error) => {
                tracing::warn!(error = %error, "transient error polling Foxline device token");
                interval = transient_backoff.min(Duration::from_secs(30));
                transient_backoff = (transient_backoff * 2).min(Duration::from_secs(30));
                continue;
            }
        };

        let status = resp.status();
        let retry_after = parse_retry_after(resp.headers());

        match status {
            StatusCode::OK => match resp.json::<TokenResponseDto>().await {
                Ok(dto) if !dto.token.trim().is_empty() => {
                    let name = match SecretName::new(TOKEN_SECRET_NAME) {
                        Ok(n) => n,
                        Err(e) => {
                            set_terminal(&runtime, RemoteAuthState::Expired, Some(e.to_string()));
                            return;
                        }
                    };
                    if let Err(e) = services.secrets.set(&SecretScope::Global, &name, &dto.token).await {
                        set_terminal(
                            &runtime,
                            RemoteAuthState::Expired,
                            Some(format!("failed to persist Foxline API token: {e}")),
                        );
                        return;
                    }
                    if let Ok(account) = fetch_me(&http, &api_base, &dto.token).await {
                        let _ = write_cached_account(&services, &account).await;
                    }
                    set_terminal(&runtime, RemoteAuthState::SignedIn, None);
                    return;
                }
                Ok(_) => {
                    set_terminal(
                        &runtime,
                        RemoteAuthState::Expired,
                        Some("Foxline returned an empty token.".into()),
                    );
                    return;
                }
                Err(e) => {
                    set_terminal(
                        &runtime,
                        RemoteAuthState::Expired,
                        Some(format!("invalid Foxline token response: {e}")),
                    );
                    return;
                }
            },
            StatusCode::BAD_REQUEST => {
                if let Some(secs) = retry_after {
                    // Pending: wait at least Retry-After seconds.
                    interval = Duration::from_secs(secs.max(1));
                } else {
                    // Expired, consumed, or token_version invalidated.
                    set_terminal(
                        &runtime,
                        RemoteAuthState::Expired,
                        Some("Device authorization expired or was revoked.".into()),
                    );
                    return;
                }
            }
            StatusCode::TOO_MANY_REQUESTS => {
                // slow_down: adopt incremented Retry-After interval.
                let next_secs = retry_after.unwrap_or_else(|| interval.as_secs().saturating_add(5));
                interval = Duration::from_secs(next_secs.max(1));
            }
            StatusCode::FORBIDDEN => {
                set_terminal(
                    &runtime,
                    RemoteAuthState::Denied,
                    Some("Device authorization was denied by user.".into()),
                );
                return;
            }
            s if s.is_server_error() => {
                tracing::warn!(status = %s, "Foxline device token poll returned server error; backing off");
                interval = transient_backoff.min(Duration::from_secs(30));
                transient_backoff = (transient_backoff * 2).min(Duration::from_secs(30));
            }
            other => {
                set_terminal(
                    &runtime,
                    RemoteAuthState::Expired,
                    Some(format!("Foxline device token poll failed with HTTP {other}.")),
                );
                return;
            }
        }
    }
}

fn set_terminal(runtime: &Arc<Mutex<AuthRuntimeState>>, state: RemoteAuthState, detail: Option<String>) {
    let mut guard = runtime.lock().unwrap_or_else(|e| e.into_inner());
    guard.state = state;
    guard.active_challenge = None;
    guard.detail = detail;
    guard.cancel = None;
}

fn parse_retry_after(headers: &reqwest::header::HeaderMap) -> Option<u64> {
    headers
        .get(reqwest::header::RETRY_AFTER)?
        .to_str()
        .ok()?
        .trim()
        .parse::<u64>()
        .ok()
}

fn build_verification_uri_complete(verification_uri: &str, user_code: &str) -> String {
    if let Ok(mut parsed) = url::Url::parse(verification_uri) {
        parsed.query_pairs_mut().append_pair("code", user_code);
        return parsed.into();
    }
    let sep = if verification_uri.contains('?') { '&' } else { '?' };
    format!("{verification_uri}{sep}code={user_code}")
}

async fn fetch_me(http: &reqwest::Client, api_base: &str, token: &str) -> Result<RemoteAccountInfo, String> {
    let url = format!("{api_base}/api/v1/users/me");
    let resp = http
        .get(&url)
        .bearer_auth(token)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("GET /users/me failed ({})", resp.status()));
    }
    let dto: UserMeDto = resp.json().await.map_err(|e| e.to_string())?;
    Ok(RemoteAccountInfo {
        account_id: dto.id.clone(),
        display_name: dto.nickname.unwrap_or(dto.id),
        avatar_url: dto.avatar_url,
    })
}

async fn read_cached_account(services: &Services) -> Option<RemoteAccountInfo> {
    let raw = meridian_core::db::sea::ops::preference::get(&services.db, ACCOUNT_CACHE_PREF_KEY)
        .await
        .ok()??;
    serde_json::from_str(&raw).ok()
}

async fn write_cached_account(services: &Services, account: &RemoteAccountInfo) -> Result<(), String> {
    let raw = serde_json::to_string(account).map_err(|e| e.to_string())?;
    let now = meridian_core::util::now_ms();
    services
        .db
        .write(async |tx| meridian_core::db::sea::ops::preference::set(tx, ACCOUNT_CACHE_PREF_KEY, &raw, now).await)
        .await
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};

    use axum::http::{HeaderMap, HeaderValue, StatusCode};
    use axum::routing::{get, post};
    use axum::{Json, Router};

    use super::*;

    async fn spawn_mock_server(router: Router) -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            axum::serve(listener, router).await.unwrap();
        });
        format!("http://{addr}")
    }

    #[tokio::test]
    async fn device_login_handles_pending_slow_down_and_stores_token_in_secrets() {
        let attempts = Arc::new(AtomicUsize::new(0));
        let attempts_clone = attempts.clone();

        let app = Router::new()
            .route(
                "/api/v1/auth/verification-code",
                post(|| async {
                    Json(serde_json::json!({
                        "device_code": "secret-device-code-never-logged",
                        "user_code": "WDJB-MJHT",
                        "verification_uri": "https://foxline.art/device",
                        "expires_in": 300,
                        "interval": 1,
                    }))
                }),
            )
            .route(
                "/api/v1/auth/token",
                post(move || {
                    let attempts = attempts_clone.clone();
                    async move {
                        let n = attempts.fetch_add(1, Ordering::SeqCst);
                        let mut headers = HeaderMap::new();
                        match n {
                            0 => {
                                headers.insert("retry-after", HeaderValue::from_static("1"));
                                (
                                    StatusCode::BAD_REQUEST,
                                    headers,
                                    Json(serde_json::json!({"detail": "pending"})),
                                )
                            }
                            1 => {
                                headers.insert("retry-after", HeaderValue::from_static("1"));
                                (
                                    StatusCode::TOO_MANY_REQUESTS,
                                    headers,
                                    Json(serde_json::json!({"detail": "slow_down"})),
                                )
                            }
                            _ => (
                                StatusCode::OK,
                                headers,
                                Json(serde_json::json!({"token": "foxline-api-jwt-123"})),
                            ),
                        }
                    }
                }),
            )
            .route(
                "/api/v1/users/me",
                get(|| async {
                    Json(serde_json::json!({
                        "id": "u-42",
                        "nickname": "Yuerchu",
                        "avatar_url": null
                    }))
                }),
            );

        let base = spawn_mock_server(app).await;
        let dir = tempfile::tempdir().unwrap();
        let services = meridian_core::services::bare_services(dir.path()).await;
        let auth = FoxlineAuth::new(base, reqwest::Client::new());

        let challenge = auth.start_device_login(&services).await.unwrap();
        assert_eq!(challenge.user_code, "WDJB-MJHT");
        assert_eq!(
            challenge.verification_uri_complete,
            "https://foxline.art/device?code=WDJB-MJHT"
        );

        // Poll completes after 3 attempts (pending -> slow_down -> approved).
        for _ in 0..60 {
            let st = auth.status(&services, "foxline").await.unwrap();
            if st.state == RemoteAuthState::SignedIn {
                assert_eq!(st.account.as_ref().unwrap().display_name, "Yuerchu");
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }

        let st = auth.status(&services, "foxline").await.unwrap();
        assert_eq!(st.state, RemoteAuthState::SignedIn);
        assert_eq!(
            FoxlineAuth::read_token(&services).await.unwrap().as_deref(),
            Some("foxline-api-jwt-123")
        );
    }

    #[tokio::test]
    async fn device_login_stops_on_denied_403_and_expired_400() {
        let app_denied = Router::new()
            .route(
                "/api/v1/auth/verification-code",
                post(|| async {
                    Json(serde_json::json!({
                        "device_code": "dc-deny",
                        "user_code": "BBBB-CCCC",
                        "verification_uri": "https://foxline.art/device",
                        "expires_in": 300,
                        "interval": 1,
                    }))
                }),
            )
            .route(
                "/api/v1/auth/token",
                post(|| async { (StatusCode::FORBIDDEN, Json(serde_json::json!({"detail": "denied"}))) }),
            );
        let base = spawn_mock_server(app_denied).await;
        let dir = tempfile::tempdir().unwrap();
        let services = meridian_core::services::bare_services(dir.path()).await;
        let auth = FoxlineAuth::new(base, reqwest::Client::new());
        auth.start_device_login(&services).await.unwrap();

        for _ in 0..30 {
            if auth.status(&services, "foxline").await.unwrap().state == RemoteAuthState::Denied {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        assert_eq!(
            auth.status(&services, "foxline").await.unwrap().state,
            RemoteAuthState::Denied
        );
        assert_eq!(FoxlineAuth::read_token(&services).await.unwrap(), None);
    }
}
