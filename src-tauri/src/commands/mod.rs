/// Hosted coding-agent sessions. Desktop only, like the core module behind it.
#[cfg(not(target_os = "android"))]
pub mod acp;
pub mod app_info;
pub mod approval;
pub mod approval_adapter;
pub mod assistant;
/// Commands that outlive their turn. Desktop only, like the core module behind it.
#[cfg(not(target_os = "android"))]
pub mod background;
#[cfg(not(target_os = "android"))]
pub mod board;
pub mod chat;
pub mod composer_draft;
pub mod conversation;
pub mod dev;
pub mod dream;
pub mod entity_response;
#[cfg(not(target_os = "android"))]
pub mod hooks;
/// The input method: the Windows text service and its host, and the Android
/// keyboard, configured from here.
#[cfg(any(windows, target_os = "android"))]
pub mod ime;
pub mod journal;
pub mod local_model;
pub mod logs;
pub mod mcp;
pub mod media_gen;
pub mod memory;
pub mod message;
pub mod model_config;
pub mod notify;
pub mod plan_review;
pub mod preference;
pub mod project;
pub mod provider;
pub mod queue;
#[cfg(not(target_os = "android"))]
pub mod remote;
/// Pluggable remote hosted agent adapters (platform-neutral IPC surface).
pub mod remote_agent;
pub mod secret;
pub mod skill;
pub mod sub_agent;
pub mod system_notice;
pub mod todo;
pub mod tool_system;
pub mod usage;
#[cfg_attr(target_os = "android", path = "user_command_android.rs")]
pub mod user_command;
pub mod voice;
pub mod workspace;
