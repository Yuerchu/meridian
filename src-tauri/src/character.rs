//! Desktop/mobile Tauri character assembly built additively on top of
//! [`meridian_core::agent::character::CharacterBase`].
//!
//! `meridian-core` owns only `CharacterBase` and atomic capability mixins.
//! This module composes the full interactive desktop (and Android) character
//! profile — mounting only capabilities backed by live runtime ports — plus
//! helper builders for delegated sub-agent turns.

use std::sync::Arc;

use meridian_core::agent::character::{CharacterAssembly, CharacterBase};
use meridian_core::agent::hooks::{DeclaredTool, ToolMixin};
use meridian_core::agent::mixins::BuiltinMixin;
use meridian_core::agent::modes::Modes;
use meridian_core::agent::sub_agents::SubAgentCatalog;
use meridian_core::provider::ServerToolKind;
use meridian_core::tools::command_shell::CommandShell;

/// Interactive Meridian desktop / mobile character profile.
pub struct DesktopCharacter;

pub struct DesktopCharacterSpec {
    pub persona: String,
    pub context_blocks: Vec<String>,
    pub mode: Modes,
    pub supports_tools: bool,
    pub server_tools: Vec<ServerToolKind>,
    pub sub_agents: Option<SubAgentCatalog>,
    pub mcp_tools: Vec<DeclaredTool>,
    pub command_shell: Option<CommandShell>,
    pub plugin_mixins: Vec<Arc<dyn ToolMixin>>,
}

impl DesktopCharacter {
    /// Assemble a foreground desktop/mobile conversation character.
    pub fn assemble(spec: DesktopCharacterSpec) -> CharacterAssembly {
        Self::assemble_for_target(spec, cfg!(target_os = "android"), cfg!(target_os = "windows"))
    }

    fn assemble_for_target(spec: DesktopCharacterSpec, is_android: bool, is_windows: bool) -> CharacterAssembly {
        let mut builder = CharacterBase::new(spec.persona)
            .with_mode(spec.mode)
            .with_supports_tools(spec.supports_tools)
            .with_server_tools(spec.server_tools)
            .with_context_blocks(spec.context_blocks)
            .with_builtin(BuiltinMixin::workspace_fs());

        if is_android {
            let _ = spec.command_shell;
            builder = builder.with_builtin(BuiltinMixin::PhoneUse);
        } else {
            builder = builder
                .with_builtin(BuiltinMixin::shell_exec(spec.command_shell))
                .with_builtin(BuiltinMixin::BackgroundJobs)
                .with_builtin(BuiltinMixin::BoardCollab);
            if is_windows {
                builder = builder.with_builtin(BuiltinMixin::ComputerUse);
            }
        }

        builder = builder
            .with_builtin(BuiltinMixin::InteractiveUi)
            .with_builtin(BuiltinMixin::PlanMode)
            .with_builtin(BuiltinMixin::Todo)
            .with_builtin(BuiltinMixin::WebSearch)
            .with_builtin(BuiltinMixin::Skills)
            .with_builtin(BuiltinMixin::diagnostics())
            .with_builtin(BuiltinMixin::MediaGen)
            .with_builtin(BuiltinMixin::RedactionTools);

        if let Some(catalog) = spec.sub_agents {
            builder = builder.with_builtin(BuiltinMixin::SubAgent { catalog });
        }

        builder
            .with_builtin(BuiltinMixin::Mcp { tools: spec.mcp_tools })
            .with_builtin(BuiltinMixin::memory())
            .with_builtin(BuiltinMixin::CustomTools)
            .with_plugin_mixins(spec.plugin_mixins)
            .build()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use meridian_core::agent::turn_config::{TurnConfigResolveRequest, resolve_on};
    use meridian_core::db::sea::sea_test_db;
    use meridian_core::redaction::RedactionEngine;
    use meridian_core::tools::ToolRegistry;
    use std::path::PathBuf;

    #[tokio::test]
    async fn desktop_character_exposes_board_and_computer_use_to_native_turns_but_not_sub_agents() {
        let db = sea_test_db().await;
        let registry = ToolRegistry::new(
            PathBuf::from("/nonexistent"),
            PathBuf::from("/nonexistent"),
            Arc::new(RedactionEngine::disabled()),
        );
        let character = DesktopCharacter::assemble(DesktopCharacterSpec {
            persona: "Test persona.".into(),
            context_blocks: vec![],
            mode: Modes::Switchable(Modes::Fixed.spec()),
            supports_tools: true,
            server_tools: vec![],
            sub_agents: None,
            mcp_tools: vec![],
            command_shell: None,
            plugin_mixins: vec![],
        });

        let cfg = resolve_on(
            &db,
            &registry,
            TurnConfigResolveRequest {
                assistant: None,
                conversation_id: "c-native".into(),
                project_id: None,
                character: character.clone(),
            },
        )
        .await
        .unwrap();

        #[cfg(not(target_os = "android"))]
        for name in [
            "board_request_review",
            "board_submit_review",
            "board_list_peers",
            "board_lock",
        ] {
            assert!(cfg.offered.contains(name), "native desktop turn missing `{name}`");
        }

        #[cfg(target_os = "windows")]
        {
            for name in [
                "computer_list_windows",
                "computer_capture",
                "computer_inspect_ui",
                "computer_focus_window",
                "computer_click",
                "computer_type_text",
                "computer_press_key",
                "computer_scroll",
            ] {
                assert!(cfg.offered.contains(name), "native Windows turn missing `{name}`");
            }
            assert!(cfg.system_prompt.contains("# Desktop Computer Use"));
        }

        // Neither Explore nor working sub-agents inherit BoardCollab or ComputerUse.
        let explore = character.derive_explore_readonly("Explore", true, vec![], vec![]);
        let explore_cfg = resolve_on(
            &db,
            &registry,
            TurnConfigResolveRequest {
                assistant: None,
                conversation_id: "c-explore".into(),
                project_id: None,
                character: explore,
            },
        )
        .await
        .unwrap();
        assert!(!explore_cfg.offered.contains("computer_click"));
        assert!(!explore_cfg.offered.contains("board_request_review"));

        let worker = character.derive_working_sub_agent("Worker", true, vec![], None, vec![]);
        let worker_cfg = resolve_on(
            &db,
            &registry,
            TurnConfigResolveRequest {
                assistant: None,
                conversation_id: "c-worker".into(),
                project_id: None,
                character: worker,
            },
        )
        .await
        .unwrap();
        assert!(!worker_cfg.offered.contains("computer_click"));
        assert!(!worker_cfg.offered.contains("board_request_review"));
    }

    #[test]
    fn android_character_mounts_phone_use_for_foreground_only_and_desktop_does_not() {
        let android = DesktopCharacter::assemble_for_target(
            DesktopCharacterSpec {
                persona: "Android test persona.".into(),
                context_blocks: vec![],
                mode: Modes::Switchable(Modes::Fixed.spec()),
                supports_tools: true,
                server_tools: vec![],
                sub_agents: None,
                mcp_tools: vec![],
                command_shell: None,
                plugin_mixins: vec![],
            },
            true,
            false,
        );

        assert!(
            android
                .builtin_mixins
                .iter()
                .any(|m| matches!(m, BuiltinMixin::PhoneUse)),
            "Android character must mount BuiltinMixin::PhoneUse"
        );
        assert!(
            !android.builtin_mixins.iter().any(|m| matches!(
                m,
                BuiltinMixin::ShellExec { .. }
                    | BuiltinMixin::BackgroundJobs
                    | BuiltinMixin::BoardCollab
                    | BuiltinMixin::ComputerUse
            )),
            "Android character must not mount desktop-only mixins"
        );

        let explore = android.derive_explore_readonly("Explore", true, vec![], vec![]);
        assert!(
            !explore
                .builtin_mixins
                .iter()
                .any(|m| matches!(m, BuiltinMixin::PhoneUse)),
            "Explore sub-agent must not inherit PhoneUse"
        );

        let worker = android.derive_working_sub_agent("Worker", true, vec![], None, vec![]);
        assert!(
            !worker
                .builtin_mixins
                .iter()
                .any(|m| matches!(m, BuiltinMixin::PhoneUse)),
            "Working sub-agent must not inherit PhoneUse"
        );

        let windows = DesktopCharacter::assemble_for_target(
            DesktopCharacterSpec {
                persona: "Windows test persona.".into(),
                context_blocks: vec![],
                mode: Modes::Switchable(Modes::Fixed.spec()),
                supports_tools: true,
                server_tools: vec![],
                sub_agents: None,
                mcp_tools: vec![],
                command_shell: None,
                plugin_mixins: vec![],
            },
            false,
            true,
        );
        assert!(
            windows
                .builtin_mixins
                .iter()
                .any(|m| matches!(m, BuiltinMixin::ComputerUse))
        );
        assert!(
            !windows
                .builtin_mixins
                .iter()
                .any(|m| matches!(m, BuiltinMixin::PhoneUse))
        );
    }
}
