//! Letting another device use this one.
//!
//! The desktop is the whole app — the database, the keys, the agent loop — and
//! this is how a second device reaches it rather than keeping a copy. There is
//! no synchronisation anywhere in here on purpose: a phone that connects is
//! looking at the same rows the window is, a turn it starts runs in this
//! process, and closing the phone does not stop it.
//!
//! Which is also why this lives in the shell rather than in `meridian-core`.
//! What it dispatches to are the Tauri commands, and those are the shell's.
//! A headless build would want them in the core instead; nothing here assumes
//! a window, so that day is a move rather than a rewrite.
//!
//! ## What this is not
//!
//! Not the hook endpoint. That one answers a local process, refuses anything
//! carrying an `Origin`, and fails open because a missed review costs one
//! review. This one answers a device across the room, has to satisfy a browser's
//! preflight, and fails closed: no token, no answer.

pub(crate) mod dispatch;
pub(crate) mod http;
pub(crate) mod ws;

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

use meridian_core::db::sea::cap::Db;
use meridian_core::events::SinkId;
use meridian_core::listen_guard::validate_listen_config;
use meridian_core::secrets::{SecretName, SecretScope, SecretsManager};
use meridian_core::services::Services;
use tokio::net::TcpListener;
use tokio::sync::{Mutex, watch};

/// Global secret name holding the desktop remote-access *server* bearer token.
/// Distinct from the client-side `REMOTE_TOKEN` secret used when connecting to
/// another host.
pub const REMOTE_SERVER_TOKEN_SECRET: &str = "REMOTE_SERVER_TOKEN";

fn remote_server_token_secret_name() -> SecretName {
    SecretName::new(REMOTE_SERVER_TOKEN_SECRET).expect("static REMOTE_SERVER_TOKEN is a valid SecretName")
}

/// Not 8765 (the hook endpoint) and not 6700 (OneBot). Nothing else claims it.
const DEFAULT_PORT: u16 = 8787;

/// Bound to every interface by default because the feature has no other
/// meaning: a remote access server on loopback is reachable only by the machine
/// that already has the app open. `enabled` is what keeps that from mattering
/// until the user asks for it, and `listen_guard` is what stops it happening
/// without a token.
const DEFAULT_HOST: &str = "0.0.0.0";

#[derive(Debug, Clone)]
pub struct ListenConfig {
    pub enabled: bool,
    pub host: String,
    pub port: u16,
    /// Minted on first enable, like the hook token. What the user types into
    /// their phone once.
    pub token: Option<String>,
}

impl Default for ListenConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            host: DEFAULT_HOST.into(),
            port: DEFAULT_PORT,
            token: None,
        }
    }
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct RemoteStatusResponse {
    pub enabled: bool,
    pub running: bool,
    pub host: String,
    pub port: u16,
    /// Live websocket connections. The one number that says whether the phone
    /// on the sofa is actually attached, which "running" does not.
    pub connections: usize,
}

fn parse_stored_bool(key: &str, raw: Option<String>, default: bool) -> Result<bool, String> {
    match raw.as_deref() {
        None => Ok(default),
        Some("true") => Ok(true),
        Some("false") => Ok(false),
        Some(value) => Err(format!("preference {key} must be 'true' or 'false', got {value:?}")),
    }
}

fn parse_stored_port(key: &str, raw: Option<String>, default: u16) -> Result<u16, String> {
    let Some(raw) = raw else {
        return Ok(default);
    };
    let port = raw
        .parse::<u16>()
        .map_err(|error| format!("preference {key} has invalid port {raw:?}: {error}"))?;
    if port.to_string() != raw {
        return Err(format!(
            "preference {key} must use canonical decimal digits, got {raw:?}"
        ));
    }
    Ok(port)
}

async fn read_preference(db: &Db, key: &str) -> Result<Option<String>, String> {
    meridian_core::db::sea::ops::preference::get(db, key)
        .await
        .map_err(|error| format!("failed to read preference {key}: {error}"))
}

/// One-time idempotent migration from plaintext `preferences["remote.token"]`
/// into [`SecretsManager`] (`REMOTE_SERVER_TOKEN`).
///
/// Writes to the secret store first and removes the SQLite row only after the
/// secret write is confirmed. Does not touch the secret store when no legacy
/// plaintext token exists.
pub async fn migrate_legacy_token(db: &Db, secrets: &SecretsManager) -> Result<(), String> {
    use meridian_core::db::sea::ops::preference;

    // pool-read-before-write: SecretsManager file/keyring I/O must not run under a SQLite write lock;
    // the follow-up write transaction only deletes remote.token after the encrypted write succeeds.
    let legacy = preference::get(db, "remote.token")
        .await
        .map_err(|error| format!("failed to read legacy preference remote.token: {error}"))?;
    let Some(raw) = legacy else {
        return Ok(());
    };

    if !raw.is_empty() {
        let name = remote_server_token_secret_name();
        let existing = secrets
            .get(&SecretScope::Global, &name)
            .await
            .map_err(|error| format!("failed to inspect {REMOTE_SERVER_TOKEN_SECRET} during migration: {error}"))?;
        if existing.as_deref().is_none_or(str::is_empty) {
            secrets.set(&SecretScope::Global, &name, &raw).await.map_err(|error| {
                format!("failed to migrate remote.token into {REMOTE_SERVER_TOKEN_SECRET}: {error}")
            })?;
        }
    }

    db.write(async |tx| preference::delete(tx, "remote.token").await)
        .await
        .map_err(|error| format!("failed to clear legacy preference remote.token: {error}"))?;
    if !raw.is_empty() {
        tracing::info!("migrated legacy remote.token preference into encrypted secrets vault");
    }
    Ok(())
}

pub async fn load_config(db: &Db, secrets: &SecretsManager) -> Result<ListenConfig, String> {
    let enabled = parse_stored_bool("remote.enabled", read_preference(db, "remote.enabled").await?, false)?;
    let host = read_preference(db, "remote.host")
        .await?
        .unwrap_or_else(|| DEFAULT_HOST.into());
    let port = parse_stored_port("remote.port", read_preference(db, "remote.port").await?, DEFAULT_PORT)?;
    let token = secrets
        .get(&SecretScope::Global, &remote_server_token_secret_name())
        .await
        .map_err(|error| format!("failed to read {REMOTE_SERVER_TOKEN_SECRET}: {error}"))?
        .filter(|s| !s.is_empty());

    Ok(ListenConfig {
        enabled,
        host,
        port,
        token,
    })
}

/// Persists the bearer token in [`SecretsManager`] first, then writes the
/// remaining keys in one transaction (removing any legacy
/// `preferences["remote.token"]` row).
pub async fn save_config(db: &Db, secrets: &SecretsManager, config: &ListenConfig) -> Result<(), String> {
    use meridian_core::db::sea::ops::preference;

    let token_name = remote_server_token_secret_name();
    match config.token.as_deref().filter(|s| !s.is_empty()) {
        Some(token) => {
            secrets
                .set(&SecretScope::Global, &token_name, token)
                .await
                .map_err(|error| format!("failed to save {REMOTE_SERVER_TOKEN_SECRET}: {error}"))?;
        }
        None => {
            secrets
                .delete(&SecretScope::Global, &token_name)
                .await
                .map_err(|error| format!("failed to delete {REMOTE_SERVER_TOKEN_SECRET}: {error}"))?;
        }
    }

    let now = meridian_core::util::now_ms();
    db.write(async |tx| {
        preference::set(tx, "remote.enabled", if config.enabled { "true" } else { "false" }, now).await?;
        preference::set(tx, "remote.host", &config.host, now).await?;
        preference::set(tx, "remote.port", &config.port.to_string(), now).await?;
        preference::delete(tx, "remote.token").await
    })
    .await
    .map_err(|error| error.to_string())
}

/// Everything a request needs, shared by every connection.
pub(crate) struct SharedState {
    pub config: ListenConfig,
    pub services: Services,
    /// What the dispatcher hands to a command.
    ///
    /// The commands take an `AppHandle` and this is the shell, so there is no
    /// reason to make them take anything else: a remote call ends up in exactly
    /// the same function the window calls, with the same argument. It is the
    /// one place in here that touches Tauri, and it is why moving this module
    /// into a headless build means changing this field rather than rewriting
    /// the dispatcher.
    pub app: tauri::AppHandle,
    /// Where events go once this server is listening.
    pub fanout: Arc<ws::WsFanout>,
    /// Read tickets, one per live websocket.
    ///
    /// Attachments are loaded by putting a URL in an `<img src>`, which cannot
    /// carry an `Authorization` header — so the credential has to be in the URL,
    /// and the bearer token must not be: it is the key to everything else and
    /// URLs end up in logs, in history, in a screenshot of the devtools.
    ///
    /// A ticket is minted when a device authenticates its websocket and dropped
    /// when that socket closes, so it is worth nothing to anyone who finds it
    /// later, and it opens only the attachment directory.
    pub tickets: std::sync::Mutex<std::collections::HashSet<String>>,
    /// Mirrors `fanout.len()` so `status` can be answered without taking that
    /// lock from a command thread.
    pub connections: AtomicUsize,
}

pub struct RemoteServer {
    state: Arc<SharedState>,
    shutdown_tx: watch::Sender<bool>,
    running: Arc<AtomicBool>,
    /// The bus registration, so stopping takes it back out. A fan-out left
    /// registered after the server stops would keep being handed every event in
    /// the app for the rest of the process's life.
    sink: std::sync::Mutex<Option<SinkId>>,
}

impl RemoteServer {
    pub fn new(services: Services, config: ListenConfig, app: tauri::AppHandle) -> Self {
        let (shutdown_tx, _) = watch::channel(false);
        Self {
            state: Arc::new(SharedState {
                config,
                services,
                app,
                fanout: Arc::new(ws::WsFanout::default()),
                tickets: std::sync::Mutex::new(std::collections::HashSet::new()),
                connections: AtomicUsize::new(0),
            }),
            shutdown_tx,
            running: Arc::new(AtomicBool::new(false)),
            sink: std::sync::Mutex::new(None),
        }
    }

    pub fn is_running(&self) -> bool {
        self.running.load(Ordering::Relaxed)
    }

    pub fn status(&self) -> RemoteStatusResponse {
        RemoteStatusResponse {
            enabled: self.state.config.enabled,
            running: self.is_running(),
            host: self.state.config.host.clone(),
            port: self.state.config.port,
            connections: self.state.connections.load(Ordering::Relaxed),
        }
    }

    pub fn config(&self) -> &ListenConfig {
        &self.state.config
    }

    pub fn start(&self) -> Result<(), String> {
        if self.is_running() {
            return Err("remote access is already running".into());
        }
        validate_listen_config(
            &self.state.config.host,
            self.state.config.token.as_deref(),
            "the remote access token",
        )?;

        let state = self.state.clone();
        let running = self.running.clone();
        let mut shutdown_rx = self.shutdown_tx.subscribe();

        // Set before the task starts, so a `start` immediately followed by
        // another cannot both get past the check above.
        running.store(true, Ordering::Relaxed);

        // Registered before the socket is bound, so nothing can connect and
        // then miss an event that happened while this was being set up.
        // Non-critical: a device that has gone away must not fail the turn that
        // was writing to it -- see the `Emit` doc for the other reading.
        let id = self.state.services.events.register(self.state.fanout.clone(), false);
        *self.sink.lock().unwrap_or_else(|e| e.into_inner()) = Some(id);

        tokio::spawn(async move {
            let addr = format!("{}:{}", state.config.host, state.config.port);
            let listener = match TcpListener::bind(&addr).await {
                Ok(l) => {
                    tracing::info!("remote access listening on {addr}");
                    l
                }
                Err(e) => {
                    tracing::error!(error = %e, "failed to bind remote access to {addr}");
                    // The registration happened before the bind, so this exit
                    // owes it back. Left behind, the fan-out keeps being handed
                    // every event in the app for the rest of the process's life
                    // — and a retry would overwrite the stored id, making the
                    // first one unreachable.
                    state.services.events.unregister(id);
                    running.store(false, Ordering::Relaxed);
                    return;
                }
            };

            let shutdown = async move {
                loop {
                    // `Err` means every sender was dropped, i.e. this server was
                    // replaced by a newer one. Same meaning as `true`, and not
                    // treating it that way spins on a closed channel.
                    match shutdown_rx.changed().await {
                        Err(_) => break,
                        Ok(()) => {
                            if *shutdown_rx.borrow() {
                                break;
                            }
                        }
                    }
                }
                tracing::info!("remote access shutting down");
            };

            // Whatever ends the server, the registration goes back: a graceful
            // shutdown reaches `stop`, but an error return does not.
            let _guard = SinkGuard {
                events: state.services.events.clone(),
                id,
            };

            if let Err(e) = axum::serve(listener, http::router(state.clone()))
                .with_graceful_shutdown(shutdown)
                .await
            {
                tracing::error!(error = %e, "remote access server ended with an error");
            }
            running.store(false, Ordering::Relaxed);
        });

        Ok(())
    }

    pub fn stop(&self) {
        if let Some(id) = self.sink.lock().unwrap_or_else(|e| e.into_inner()).take() {
            self.state.services.events.unregister(id);
        }
        let _ = self.shutdown_tx.send(true);
        self.running.store(false, Ordering::Relaxed);
    }
}

/// Start the server if the user has it enabled, and hand it back either way, so
/// the IPC commands always have something to talk to.
pub(crate) async fn maybe_start(services: Services, config: ListenConfig, app: tauri::AppHandle) -> AppRemote {
    let enabled = config.enabled;

    let server = RemoteServer::new(services, config, app);
    if enabled {
        if let Err(e) = server.start() {
            tracing::error!(error = %e, "failed to auto-start remote access");
        }
    } else {
        tracing::info!("remote access disabled, skipping auto-start");
    }

    AppRemote(Arc::new(Mutex::new(server)))
}

pub struct AppRemote(pub Arc<Mutex<RemoteServer>>);

/// Hands a bus registration back however the serving task ends.
///
/// `stop` unregisters on the path where somebody asked it to stop. This covers
/// the ones nobody asked for: the server returning an error, or the task being
/// dropped. A sink left registered is not idle — it is handed every event in
/// the app, forever, queueing for connections that are gone.
struct SinkGuard {
    events: meridian_core::events::EventBus,
    id: SinkId,
}

impl Drop for SinkGuard {
    fn drop(&mut self) {
        self.events.unregister(self.id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use meridian_core::db::sea::sea_test_db;
    use meridian_core::keyring::test_support::MockKeyringStore;

    fn test_secrets() -> (tempfile::TempDir, SecretsManager) {
        let dir = tempfile::tempdir().unwrap();
        let mgr = SecretsManager::new_with_keyring_store(dir.path().to_path_buf(), Arc::new(MockKeyringStore::new()));
        (dir, mgr)
    }

    #[test]
    fn stored_remote_scalars_use_exact_wire_spellings() {
        assert!(parse_stored_bool("remote.enabled", Some("yes".into()), false).is_err());
        assert!(parse_stored_port("remote.port", Some("08787".into()), DEFAULT_PORT).is_err());
        assert!(!parse_stored_bool("remote.enabled", None, false).unwrap());
        assert_eq!(
            parse_stored_port("remote.port", None, DEFAULT_PORT).unwrap(),
            DEFAULT_PORT
        );
    }

    #[tokio::test]
    async fn legacy_remote_token_migrates_without_colliding_with_client_remote_token() {
        let (_dir, secrets) = test_secrets();
        let db = sea_test_db().await;

        // Pre-populate the client-side REMOTE_TOKEN to prove server token stays distinct.
        let client_secret = SecretName::new("REMOTE_TOKEN").unwrap();
        secrets
            .set(&SecretScope::Global, &client_secret, "client-connect-token-1234")
            .await
            .unwrap();

        db.write(async |tx| {
            meridian_core::db::sea::ops::preference::set(tx, "remote.token", "legacy-server-token-5678", 1).await
        })
        .await
        .unwrap();

        migrate_legacy_token(&db, &secrets).await.unwrap();

        assert_eq!(
            meridian_core::db::sea::ops::preference::get(&db, "remote.token")
                .await
                .unwrap(),
            None,
            "legacy plaintext remote.token must be removed from SQLite"
        );
        let cfg = load_config(&db, &secrets).await.unwrap();
        assert_eq!(cfg.token.as_deref(), Some("legacy-server-token-5678"));
        assert_eq!(
            secrets
                .get(&SecretScope::Global, &client_secret)
                .await
                .unwrap()
                .as_deref(),
            Some("client-connect-token-1234"),
            "client REMOTE_TOKEN must remain untouched"
        );

        let rotated = ListenConfig {
            enabled: true,
            token: Some("rotated-server-token-9999".into()),
            ..cfg
        };
        save_config(&db, &secrets, &rotated).await.unwrap();
        assert_eq!(
            meridian_core::db::sea::ops::preference::get(&db, "remote.token")
                .await
                .unwrap(),
            None
        );
        assert_eq!(
            load_config(&db, &secrets).await.unwrap().token.as_deref(),
            Some("rotated-server-token-9999")
        );
    }
}
