//! Shell-level encrypted vault session state machine, IPC lock gate, and
//! real lock teardown (#57 Phase 3).
//!
//! Replaces one-shot `app.manage(Services)` so locking the vault genuinely
//! tears down listeners/adapters, checkpoints & closes the SQLCipher pool,
//! zeroizes in-memory passphrases & scrypt KEKs, and drops `Services`.
//!
//! While `VaultSession` is `Locked` or `NeedsRecovery`:
//! - Only the explicit [`LOCKED_ALLOWED_COMMANDS`] whitelist may run over Tauri
//!   IPC; every other command rejects immediately with `VAULT_LOCKED: ...`.
//! - Every remote client call in `remote::dispatch` rejects immediately with
//!   `VAULT_LOCKED: ...`.
//! - While `Booting` (e.g., Android WebView firing IPC before `setup()`
//!   finishes), callers wait on the condvar up to [`SERVICES_WAIT`] before
//!   receiving the settled state — never panicking across JNI.

use std::path::PathBuf;
use std::sync::{Arc, Condvar, Mutex, OnceLock};

use meridian_core::events;
use meridian_core::secrets::SecretsManager;
use meridian_core::services::Services;
use tauri::Emitter;
#[cfg(not(target_os = "android"))]
use tauri::Manager;

/// Event channel emitted whenever the vault transitions between `unlocked`,
/// `locked`, and `needs_recovery`. The frontend listens to this event to wipe
/// sensitive Zustand stores on lock and hydrate fresh on unlock.
pub(crate) const VAULT_STATE_CHANGED_EVENT: &str = "vault-state-changed";

/// How long an early IPC arriving during `Booting` waits for `setup()` to
/// publish either `Unlocked`, `Locked`, or `NeedsRecovery`.
const SERVICES_WAIT: std::time::Duration = std::time::Duration::from_secs(30);

/// Why the vault entered the locked state.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum VaultLockReason {
    Startup,
    Manual,
    Idle,
    #[allow(dead_code)] // constructed on Windows system events
    ScreenLock,
    #[allow(dead_code)] // constructed on Windows system events
    Suspend,
    #[allow(dead_code)] // constructed on Android lifecycle transitions
    Background,
}

impl VaultLockReason {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Startup => "startup",
            Self::Manual => "manual",
            Self::Idle => "idle",
            Self::ScreenLock => "screen_lock",
            Self::Suspend => "suspend",
            Self::Background => "background",
        }
    }
}

/// Public session state reported by `get_vault_status` and
/// `vault-state-changed`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum VaultSessionStateKind {
    Unlocked,
    Locked,
    NeedsRecovery,
}

#[derive(Debug, Clone)]
pub(crate) struct LockedVaultContext {
    pub data_dir: PathBuf,
    pub reason: VaultLockReason,
}

#[derive(Debug, Clone)]
pub(crate) struct RecoveryVaultContext {
    pub data_dir: PathBuf,
    pub reason: String,
}

#[derive(Clone)]
pub(crate) enum VaultSessionState {
    Booting,
    Locked(LockedVaultContext),
    NeedsRecovery(RecoveryVaultContext),
    Unlocked(Services),
}

#[derive(Debug, Clone, serde::Serialize)]
pub(crate) struct VaultStateChangedEvent {
    pub state: VaultSessionStateKind,
    pub lock_reason: Option<VaultLockReason>,
    pub recovery_reason: Option<String>,
}

/// Snapshot of non-secret session metadata (readable even when locked or in
/// Safe Mode).
#[derive(Clone)]
pub(crate) struct VaultSessionSnapshot {
    pub state: VaultSessionStateKind,
    pub data_dir: PathBuf,
    pub lock_reason: Option<VaultLockReason>,
    pub recovery_reason: Option<String>,
    pub services: Option<Services>,
}

struct SessionSlot {
    state: VaultSessionState,
    data_dir: Option<PathBuf>,
}

static SESSION_SLOT: Mutex<SessionSlot> = Mutex::new(SessionSlot {
    state: VaultSessionState::Booting,
    data_dir: None,
});
static SESSION_CONDVAR: Condvar = Condvar::new();

/// Serializes lock / unlock / recovery / passphrase-rotation transitions so
/// two concurrent IPC calls or an auto-lock trigger + manual unlock never race.
static TRANSITION_LOCK: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();

pub(crate) fn transition_lock() -> &'static tokio::sync::Mutex<()> {
    TRANSITION_LOCK.get_or_init(|| tokio::sync::Mutex::new(()))
}

/// Commands permitted while `VaultSession` is `Locked` or `NeedsRecovery`.
///
/// Every command here either reads no database state (`get_platform`), inspects
/// non-secret vault metadata (`get_vault_status`), unlocks/recovers the vault,
/// or runs explicit out-of-band Safe Mode diagnostics/export with a user-supplied
/// Recovery Key.
pub(crate) const LOCKED_ALLOWED_COMMANDS: &[&str] = &[
    "get_platform",
    "get_vault_status",
    "open_vault_with_passphrase",
    "open_vault_with_biometric",
    "restore_vault_with_recovery_key",
    "test_vault_database",
    "export_vault_database_with_recovery_key",
];

pub(crate) fn is_command_allowed_while_locked(cmd: &str) -> bool {
    LOCKED_ALLOWED_COMMANDS.contains(&cmd)
}

/// Record `{data_dir}` once Tauri resolves it during `setup()`.
pub(crate) fn set_data_dir(data_dir: PathBuf) {
    let mut slot = SESSION_SLOT.lock().unwrap_or_else(|e| e.into_inner());
    slot.data_dir = Some(data_dir);
}

pub(crate) fn data_dir() -> Option<PathBuf> {
    SESSION_SLOT.lock().unwrap_or_else(|e| e.into_inner()).data_dir.clone()
}

pub(crate) fn publish_unlocked(services: Services) {
    let mut slot = SESSION_SLOT.lock().unwrap_or_else(|e| e.into_inner());
    slot.data_dir = Some(services.paths.data_dir.clone());
    slot.state = VaultSessionState::Unlocked(services);
    SESSION_CONDVAR.notify_all();
}

pub(crate) fn publish_locked(data_dir: PathBuf, reason: VaultLockReason) {
    let mut slot = SESSION_SLOT.lock().unwrap_or_else(|e| e.into_inner());
    slot.data_dir = Some(data_dir.clone());
    slot.state = VaultSessionState::Locked(LockedVaultContext { data_dir, reason });
    SESSION_CONDVAR.notify_all();
}

pub(crate) fn publish_needs_recovery(data_dir: PathBuf, reason: String) {
    let mut slot = SESSION_SLOT.lock().unwrap_or_else(|e| e.into_inner());
    slot.data_dir = Some(data_dir.clone());
    slot.state = VaultSessionState::NeedsRecovery(RecoveryVaultContext { data_dir, reason });
    SESSION_CONDVAR.notify_all();
}

/// Non-blocking snapshot of the current vault session, waiting only if startup
/// is still in `Booting`.
pub(crate) fn snapshot_blocking() -> Result<VaultSessionSnapshot, String> {
    let deadline = std::time::Instant::now() + SERVICES_WAIT;
    let mut slot = SESSION_SLOT.lock().unwrap_or_else(|e| e.into_inner());
    loop {
        match &slot.state {
            VaultSessionState::Unlocked(services) => {
                return Ok(VaultSessionSnapshot {
                    state: VaultSessionStateKind::Unlocked,
                    data_dir: services.paths.data_dir.clone(),
                    lock_reason: None,
                    recovery_reason: None,
                    services: Some(services.clone()),
                });
            }
            VaultSessionState::Locked(ctx) => {
                return Ok(VaultSessionSnapshot {
                    state: VaultSessionStateKind::Locked,
                    data_dir: ctx.data_dir.clone(),
                    lock_reason: Some(ctx.reason),
                    recovery_reason: None,
                    services: None,
                });
            }
            VaultSessionState::NeedsRecovery(ctx) => {
                return Ok(VaultSessionSnapshot {
                    state: VaultSessionStateKind::NeedsRecovery,
                    data_dir: ctx.data_dir.clone(),
                    lock_reason: None,
                    recovery_reason: Some(ctx.reason.clone()),
                    services: None,
                });
            }
            VaultSessionState::Booting => {
                let remaining = deadline.saturating_duration_since(std::time::Instant::now());
                if remaining.is_zero() {
                    return Err(format!("Vault session was still booting after {SERVICES_WAIT:?}"));
                }
                slot = SESSION_CONDVAR
                    .wait_timeout(slot, remaining)
                    .unwrap_or_else(|e| e.into_inner())
                    .0;
            }
        }
    }
}

/// Non-blocking check for live `Services` (returns `None` while `Booting`,
/// `Locked`, or `NeedsRecovery`).
pub(crate) fn try_unlocked_services() -> Option<Services> {
    let slot = SESSION_SLOT.lock().unwrap_or_else(|e| e.into_inner());
    match &slot.state {
        VaultSessionState::Unlocked(services) => Some(services.clone()),
        _ => None,
    }
}

/// Wait until startup leaves `Booting`, then return `Ok(Services)` if unlocked
/// or `Err("VAULT_LOCKED: ...")` if locked or in Safe Mode recovery.
pub(crate) fn require_unlocked_sync() -> Result<Services, String> {
    let snap = snapshot_blocking()?;
    match snap.services {
        Some(services) => Ok(services),
        None => match snap.state {
            VaultSessionStateKind::Locked => {
                Err("VAULT_LOCKED: Meridian is locked. Unlock the vault to continue.".into())
            }
            VaultSessionStateKind::NeedsRecovery => Err(format!(
                "VAULT_LOCKED: Meridian is in Safe Mode recovery ({}). Recover the vault to continue.",
                snap.recovery_reason.as_deref().unwrap_or("vault recovery required")
            )),
            VaultSessionStateKind::Unlocked => unreachable!(),
        },
    }
}

/// Emit `vault-state-changed` directly to the Tauri window (even when
/// `Services` / `EventBus` is torn down).
pub(crate) fn emit_vault_state_changed(
    app: &tauri::AppHandle,
    state: VaultSessionStateKind,
    lock_reason: Option<VaultLockReason>,
    recovery_reason: Option<String>,
) {
    let payload = VaultStateChangedEvent {
        state,
        lock_reason,
        recovery_reason,
    };
    if let Err(err) = app.emit(VAULT_STATE_CHANGED_EVENT, &payload) {
        tracing::debug!(error = %err, ?state, "could not emit vault-state-changed event");
    }
}

/// Wrap Tauri's generated invoke handler so every non-whitelisted command is
/// structurally blocked at the IPC boundary whenever `VaultSession` is locked
/// or in Safe Mode recovery.
pub(crate) fn gate_invoke<F>(inner: F) -> impl Fn(tauri::ipc::Invoke) -> bool + Send + Sync + 'static
where
    F: Fn(tauri::ipc::Invoke) -> bool + Send + Sync + 'static,
{
    move |invoke: tauri::ipc::Invoke| {
        let cmd = invoke.message.command();
        if !is_command_allowed_while_locked(cmd)
            && let Err(err) = require_unlocked_sync()
        {
            invoke.resolver.reject(err);
            return true;
        }
        inner(invoke)
    }
}

/// Build an `EventBus` wired to the desktop/mobile `WindowSink` and bootstrap
/// `Services` with the supplied `SecretsManager`.
pub(crate) async fn bootstrap_for_shell(
    app: &tauri::AppHandle,
    data_dir: PathBuf,
    secrets: Option<Arc<SecretsManager>>,
) -> Result<Services, String> {
    let events = events::EventBus::new();
    #[cfg(target_os = "android")]
    events.register(Arc::new(crate::live_updates::AndroidLiveUpdateSink::new()), false);
    events.register(Arc::new(crate::WindowSink(app.clone())), true);

    let services = match secrets {
        Some(mgr) => meridian_core::bootstrap::bootstrap_with_secrets(data_dir, events, mgr).await?,
        None => meridian_core::bootstrap::bootstrap(data_dir, events).await?,
    };
    services
        .remote_agents
        .register(Arc::new(meridian_foxline::FoxlineAdapter::new()));
    #[cfg(target_os = "android")]
    meridian_core::phone_use::register_driver(Arc::new(crate::phone_bridge::AndroidPhoneDriver));
    Ok(services)
}

/// Wire shell-owned subsystems around a freshly bootstrapped `Services`,
/// publish `VaultSession::Unlocked`, and start/restart background listeners.
pub(crate) async fn activate_unlocked_services(app: &tauri::AppHandle, services: Services) -> Result<(), String> {
    crate::commands::preference::refresh_auto_review_ready_flag(&services.db).await;
    let _ = services
        .turn_starter
        .set(Arc::new(crate::commands::chat::DesktopTurns(services.clone())));

    #[cfg(not(target_os = "android"))]
    let hooks_config = meridian_core::hooks::load_config(&services.db, &services.secrets)
        .await
        .map_err(|error| format!("invalid stored hooks config: {error}"))?;
    #[cfg(not(target_os = "android"))]
    let remote_config = {
        crate::remote::migrate_legacy_token(&services.db, &services.secrets).await?;
        crate::remote::load_config(&services.db, &services.secrets)
            .await
            .map_err(|error| format!("invalid stored remote config: {error}"))?
    };
    #[cfg(not(target_os = "android"))]
    let notify_config = meridian_core::notify::load_config(&services.db)
        .await
        .map_err(|error| format!("invalid stored notification config: {error}"))?;

    // Publish unlocked session BEFORE spawning background listeners so any
    // immediate IPC or listener handler sees the live `Services`.
    publish_unlocked(services.clone());

    #[cfg(not(target_os = "android"))]
    {
        let s = services.clone();
        let handle = app.clone();
        tauri::async_runtime::spawn(async move {
            let started = meridian_core::hooks::maybe_start(s, hooks_config).await;
            if let Some(existing) = handle.try_state::<meridian_core::hooks::AppHooks>() {
                let mut guard = existing.0.lock().await;
                guard.stop();
                let new_inner = started.0.lock().await;
                // Replace via new server built from started's config:
                drop(new_inner);
                if let Ok(inner) = Arc::try_unwrap(started.0) {
                    *guard = inner.into_inner();
                }
            } else {
                handle.manage(started);
            }
        });

        let s = services.clone();
        let handle = app.clone();
        tauri::async_runtime::spawn(async move {
            let started = crate::remote::maybe_start(s, remote_config, handle.clone()).await;
            if let Some(existing) = handle.try_state::<crate::remote::AppRemote>() {
                let mut guard = existing.0.lock().await;
                guard.stop();
                if let Ok(inner) = Arc::try_unwrap(started.0) {
                    *guard = inner.into_inner();
                }
            } else {
                handle.manage(started);
            }
        });

        let s = services.clone();
        let handle = app.clone();
        tauri::async_runtime::spawn(async move {
            let started = meridian_core::notify::maybe_start(s, notify_config).await;
            if let Some(existing) = handle.try_state::<meridian_core::notify::AppNotify>() {
                let mut guard = existing.0.lock().await;
                guard.stop().await;
                if let Ok(inner) = Arc::try_unwrap(started.0) {
                    *guard = inner.into_inner();
                }
            } else {
                handle.manage(started);
            }
        });

        let s = services.clone();
        tauri::async_runtime::spawn(meridian_core::bootstrap::reconnect_mcp(s));

        let s = services.clone();
        tauri::async_runtime::spawn(async move {
            let live = meridian_core::db::sea::ops::conversation::all_ids(&s.db)
                .await
                .map_err(|e| e.to_string());
            match live {
                Ok(live) => {
                    s.containers.reconcile(&live).await;
                }
                Err(e) => {
                    tracing::warn!(error = %e, "skipped container reconcile; could not list conversations");
                }
            }
        });

        crate::desktop_voice_assist::boot(app.clone(), services);
    }

    #[cfg(target_os = "android")]
    {
        let s = services.clone();
        tauri::async_runtime::spawn(meridian_core::bootstrap::reconnect_mcp(s));
    }

    emit_vault_state_changed(app, VaultSessionStateKind::Unlocked, None, None);
    Ok(())
}

/// Stop all active runtime subsystems (listeners, background tasks, MCP,
/// remote agents, ACP adapters, containers) with bounded budgets.
/// Shared between [`lock_vault`] and `ExitRequested`.
pub(crate) async fn teardown_runtime_subsystems(app: &tauri::AppHandle, services: &Services) {
    #[cfg(target_os = "android")]
    let _ = app;
    // Cancel any live turns first so they stop issuing DB writes.
    let cancelled_turns = services.turns.cancel_all_turns();
    if cancelled_turns > 0 {
        tracing::info!(cancelled_turns, "cancelled active turns during teardown");
        tokio::time::sleep(std::time::Duration::from_millis(150)).await;
    }

    #[cfg(not(target_os = "android"))]
    {
        crate::desktop_voice_assist::stop_session(app, services, true);

        if let Some(hooks) = app.try_state::<meridian_core::hooks::AppHooks>() {
            hooks.0.lock().await.stop();
        }
        if let Some(remote) = app.try_state::<crate::remote::AppRemote>() {
            remote.0.lock().await.stop();
        }
        if let Some(notify) = app.try_state::<meridian_core::notify::AppNotify>() {
            let _ = tokio::time::timeout(std::time::Duration::from_secs(2), notify.0.lock().await.stop()).await;
        }

        let stopped = services.background_tasks.stop_all();
        if stopped > 0 {
            services
                .background_tasks
                .drained(crate::BACKGROUND_SHUTDOWN_BUDGET)
                .await;
        }
    }

    services.mcp.shutdown_all(crate::MCP_SHUTDOWN_BUDGET).await;

    {
        let remote_agents = services.remote_agents.clone();
        if tokio::time::timeout(std::time::Duration::from_secs(2), remote_agents.close_all())
            .await
            .is_err()
        {
            tracing::warn!("gave up waiting for remote agent sessions to close");
        }
    }

    #[cfg(not(target_os = "android"))]
    {
        let acp = services.acp.clone();
        if tokio::time::timeout(crate::ACP_SHUTDOWN_BUDGET, acp.close_all())
            .await
            .is_err()
        {
            tracing::warn!("gave up waiting for the ACP adapters to stop");
        }

        let containers = services.containers.clone();
        if tokio::time::timeout(crate::CONTAINER_SHUTDOWN_BUDGET, containers.stop_owned())
            .await
            .is_err()
        {
            tracing::warn!("gave up waiting for the command containers to stop");
        }
    }
}

/// Real vault lock teardown:
/// 1. For `Idle` triggers, defers cleanly when `defer_idle_lock_during_active_turn`
///    is enabled and a turn is currently running.
/// 2. Transitions `VaultSession` to `Locked` immediately so no new IPC or remote
///    request can enter while tearing down.
/// 3. Stops listeners, adapters, MCP servers, and background tasks.
/// 4. Flushes SQLite WAL (`PRAGMA wal_checkpoint(TRUNCATE)`) and closes the DB pool.
/// 5. Zeroizes cached passphrase & scrypt KEKs in RAM and drops `Services`.
/// 6. Emits `vault-state-changed` so the frontend wipes sensitive Zustand stores.
///
/// Returns `Ok(true)` if the vault was locked (or already locked), or `Ok(false)`
/// if an idle lock was deferred because an active turn is running.
pub(crate) async fn lock_vault(app: &tauri::AppHandle, reason: VaultLockReason) -> Result<bool, String> {
    let _transition = transition_lock().lock().await;
    let Some(services) = try_unlocked_services() else {
        return Ok(true);
    };

    let data_dir = services.paths.data_dir.clone();

    // Respect `defer_idle_lock_during_active_turn` on idle auto-lock only;
    // manual lock and OS screen-lock/sleep lock immediately.
    if reason == VaultLockReason::Idle {
        let defer = meridian_core::secrets::vault_state::read_vault_state(&data_dir)
            .ok()
            .flatten()
            .map(|s| s.lock_policy.defer_idle_lock_during_active_turn)
            .unwrap_or(true);
        if defer && services.turns.has_active_turns() {
            tracing::debug!("deferring idle vault lock while an agent turn is active");
            return Ok(false);
        }
    }

    // Flip state to Locked FIRST so new IPCs & remote calls are immediately rejected.
    publish_locked(data_dir.clone(), reason);
    emit_vault_state_changed(app, VaultSessionStateKind::Locked, Some(reason), None);

    teardown_runtime_subsystems(app, &services).await;

    if let Err(err) = services.db.checkpoint_and_close().await {
        tracing::warn!(error = %err, "checkpoint_and_close reported error during vault lock");
    }
    services.secrets.clear_in_memory_secrets();
    drop(services);

    tracing::info!(reason = reason.as_str(), "vault locked and database pool closed");
    Ok(true)
}

/// Tear down and replace the live `Services` with a newly-configured
/// `SecretsManager` (used after enabling, changing, or disabling passphrase
/// lock while the user stays unlocked).
pub(crate) async fn rebind_unlocked_session_secrets(
    app: &tauri::AppHandle,
    new_secrets: Arc<SecretsManager>,
) -> Result<(), String> {
    let _transition = transition_lock().lock().await;
    let Some(old_services) = try_unlocked_services() else {
        return Err("VAULT_LOCKED: cannot rebind secrets while vault is locked".into());
    };
    let data_dir = old_services.paths.data_dir.clone();

    teardown_runtime_subsystems(app, &old_services).await;
    if let Err(err) = old_services.db.checkpoint_and_close().await {
        tracing::warn!(error = %err, "checkpoint_and_close reported error during secret manager rebind");
    }
    old_services.secrets.clear_in_memory_secrets();
    drop(old_services);

    match bootstrap_for_shell(app, data_dir.clone(), Some(new_secrets)).await {
        Ok(new_services) => activate_unlocked_services(app, new_services).await,
        Err(err) => {
            publish_needs_recovery(data_dir, format!("failed to reopen vault after key slot change: {err}"));
            emit_vault_state_changed(app, VaultSessionStateKind::NeedsRecovery, None, Some(err.clone()));
            Err(err)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn locked_command_whitelist_is_minimal_and_excludes_data_commands() {
        assert!(is_command_allowed_while_locked("get_vault_status"));
        assert!(is_command_allowed_while_locked("open_vault_with_passphrase"));
        assert!(is_command_allowed_while_locked("restore_vault_with_recovery_key"));
        assert!(is_command_allowed_while_locked("test_vault_database"));
        assert!(is_command_allowed_while_locked(
            "export_vault_database_with_recovery_key"
        ));
        assert!(is_command_allowed_while_locked("get_platform"));

        // Data-bearing and key-revealing commands must NEVER be whitelisted while locked.
        for forbidden in [
            "list_conversations",
            "get_conversation_snapshot",
            "start_chat",
            "read_vault_recovery_key",
            "export_vault_database",
            "get_secret",
            "list_providers",
            "set_preference",
        ] {
            assert!(
                !is_command_allowed_while_locked(forbidden),
                "`{forbidden}` must be refused while locked"
            );
        }
    }
}
