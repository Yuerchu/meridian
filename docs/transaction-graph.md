# 事务调用图

由 `node scripts/check-transaction-graph.mjs --write` 生成，不要手改。
规则与用途见脚本头注释；SeaORM 迁移按这里的连通分量和事务根分期。

- 事务根（非测试）：305
- Diesel ops 调用点（db/ops 之外）：0
- Diesel API 引用：0

## R2 无法检查的 SeaORM 事务根

接收者是一次调用的结果（`get_db().write(…)`），静态上认不出闭包里哪个句柄是同一个池。

- 无

## ops 模块的事务连通分量

- 32 个：acp_context_delivery acp_session acp_session_notice assistant audit background_task board_task board_task_review cached_model composer_draft conversation conversation_tool dream mcp_server memory message message_context_item model_config model_price model_profile plan plan_review preference project provider queue queued_prompt_context_item remote_agent_session skill_binding todo turn usage
- 1 个：acp_agent
- 1 个：custom_tool
- 1 个：journal
- 1 个：media_generation
- 1 个：notification
- 1 个：redaction_rule
- 1 个：skill

## 事务根

| 位置 | 类型 | 触及的 ops 模块 |
|---|---|---|
| `src-tauri/crates/core/src/acp/import.rs` › `attach` | sea-write | acp_session, conversation |
| `src-tauri/crates/core/src/acp/import.rs` › `import` | sea-write | acp_session, acp_session_notice, assistant, audit, conversation, memory, message, model_config, model_profile, plan, project, provider, todo, turn |
| `src-tauri/crates/core/src/acp/mod.rs` › `migrate_plaintext_env` | sea-write | acp_agent |
| `src-tauri/crates/core/src/acp/mod.rs` › `remember_session` | sea-write | acp_session |
| `src-tauri/crates/core/src/acp/mod.rs` › `reopen_session` | sea-read | acp_session, conversation |
| `src-tauri/crates/core/src/acp/mod.rs` › `write_conversation_row` | sea-write | acp_session, assistant, conversation |
| `src-tauri/crates/core/src/acp/plan_review.rs` › `await_permission_decision` | sea-write | plan_review |
| `src-tauri/crates/core/src/acp/plan_review.rs` › `submit` | sea-write | plan_review |
| `src-tauri/crates/core/src/acp/plan_review.rs` › `submit` | sea-write | plan_review |
| `src-tauri/crates/core/src/acp/session.rs` › `adopt_title` | sea-write | conversation |
| `src-tauri/crates/core/src/acp/session.rs` › `pending_shell_context` | sea-read | acp_context_delivery, conversation, message, message_context_item |
| `src-tauri/crates/core/src/acp/session.rs` › `record_diffs` | sea-write | message |
| `src-tauri/crates/core/src/acp/session.rs` › `record_notice` | sea-write | acp_session_notice |
| `src-tauri/crates/core/src/acp/session.rs` › `record_phase` | sea-write | turn |
| `src-tauri/crates/core/src/acp/session.rs` › `resolve_plan_review` | sea-write | queue, queued_prompt_context_item |
| `src-tauri/crates/core/src/acp/session.rs` › `revise_stored` | sea-write | message |
| `src-tauri/crates/core/src/acp/session.rs` › `settle` | sea-write | acp_context_delivery |
| `src-tauri/crates/core/src/acp/session.rs` › `settle` | sea-write | board_task |
| `src-tauri/crates/core/src/acp/session.rs` › `write_interjections` | sea-nested | audit, memory, message, model_config, model_profile, provider, queue |
| `src-tauri/crates/core/src/acp/session.rs` › `write_interjections` | sea-write | audit, memory, message, model_config, model_profile, provider, queue |
| `src-tauri/crates/core/src/acp/session.rs` › `write_plan` | sea-write | plan, todo |
| `src-tauri/crates/core/src/acp/session.rs` › `write_prompt_row` | sea-write | audit, conversation, memory, message, message_context_item, model_config, model_profile, provider, queue, queued_prompt_context_item, turn |
| `src-tauri/crates/core/src/acp/session.rs` › `write_row` | sea-nested | audit, memory, message, model_config, model_profile, provider |
| `src-tauri/crates/core/src/acp/session.rs` › `write_row` | sea-nested | message |
| `src-tauri/crates/core/src/acp/session.rs` › `write_row` | sea-write | audit, memory, message, model_config, model_profile, provider |
| `src-tauri/crates/core/src/agent/auto_review/mod.rs` › `record` | sea-nested | audit, memory, model_config, model_profile, provider |
| `src-tauri/crates/core/src/agent/auto_review/mod.rs` › `record` | sea-nested | message |
| `src-tauri/crates/core/src/agent/auto_review/mod.rs` › `record` | sea-write | audit, memory, message, model_config, model_profile, provider |
| `src-tauri/crates/core/src/agent/auto_review/mod.rs` › `scene_text` | sea-read | conversation, message |
| `src-tauri/crates/core/src/agent/auto_review/mod.rs` › `wrap` | sea-read | — |
| `src-tauri/crates/core/src/agent/auxiliary.rs` › `configured` | sea-read | preference |
| `src-tauri/crates/core/src/agent/cache_warmer.rs` › `warm_once` | sea-write | audit, memory, model_config, model_profile, provider |
| `src-tauri/crates/core/src/agent/codex_install.rs` › `installation_id` | sea-write | preference |
| `src-tauri/crates/core/src/agent/compact.rs` › `do_compact_with_options` | sea-nested | audit, memory, model_config, model_profile, provider |
| `src-tauri/crates/core/src/agent/compact.rs` › `do_compact_with_options` | sea-read | conversation, message, message_context_item |
| `src-tauri/crates/core/src/agent/compact.rs` › `do_compact_with_options` | sea-write | audit, memory, message, model_config, model_profile, provider |
| `src-tauri/crates/core/src/agent/compact.rs` › `do_compact_with_warm_cache` | sea-nested | audit, memory, model_config, model_profile, provider |
| `src-tauri/crates/core/src/agent/compact.rs` › `do_compact_with_warm_cache` | sea-read | conversation, message |
| `src-tauri/crates/core/src/agent/compact.rs` › `do_compact_with_warm_cache` | sea-write | audit, memory, message, model_config, model_profile, provider |
| `src-tauri/crates/core/src/agent/compact.rs` › `persist_mid_turn_summary` | sea-nested | audit, memory, model_config, model_profile, provider |
| `src-tauri/crates/core/src/agent/compact.rs` › `persist_mid_turn_summary` | sea-read | conversation, message |
| `src-tauri/crates/core/src/agent/compact.rs` › `persist_mid_turn_summary` | sea-write | audit, memory, message, model_config, model_profile, provider |
| `src-tauri/crates/core/src/agent/conversation_excerpt.rs` › `freeze_conversation_refs` | sea-read | conversation, message |
| `src-tauri/crates/core/src/agent/dream/mod.rs` › `run_four_phases` | sea-write | audit, memory, model_config, model_profile, provider |
| `src-tauri/crates/core/src/agent/dream/mod.rs` › `run_four_phases` | sea-write | dream |
| `src-tauri/crates/core/src/agent/dream/mod.rs` › `run_four_phases` | sea-write | dream, memory |
| `src-tauri/crates/core/src/agent/engine/transcript.rs` › `append_tool_result` | sea-write | audit, memory, message, model_config, model_profile, provider |
| `src-tauri/crates/core/src/agent/engine/transcript.rs` › `begin_assistant` | sea-write | audit, memory, message, model_config, model_profile, provider |
| `src-tauri/crates/core/src/agent/engine/transcript.rs` › `complete_assistant_in` | sea-nested | audit, memory, model_config, model_profile, provider |
| `src-tauri/crates/core/src/agent/engine/transcript.rs` › `complete_assistant` | sea-write | audit, memory, message, model_config, model_profile, provider |
| `src-tauri/crates/core/src/agent/engine/transcript.rs` › `splice_tool_result` | sea-write | message |
| `src-tauri/crates/core/src/agent/engine/transcript.rs` › `write_steering_as` | sea-write | audit, memory, message, model_config, model_profile, provider |
| `src-tauri/crates/core/src/agent/engine/transitions.rs` › `store_mode` | sea-write | conversation |
| `src-tauri/crates/core/src/agent/engine/turn.rs` › `freeze_catalogs` | sea-read | conversation, message |
| `src-tauri/crates/core/src/agent/engine/turn.rs` › `freeze_catalogs` | sea-write | message |
| `src-tauri/crates/core/src/agent/interrupted.rs` › `confirm_delivered` | sea-write | turn |
| `src-tauri/crates/core/src/agent/interrupted.rs` › `load_block` | sea-read | turn |
| `src-tauri/crates/core/src/agent/memory_context.rs` › `persist_context_row` | sea-write | message |
| `src-tauri/crates/core/src/agent/memory_context.rs` › `plan_injection_async` | sea-read | memory |
| `src-tauri/crates/core/src/agent/model_config.rs` › `load_one` | sea-read | model_config, model_profile |
| `src-tauri/crates/core/src/agent/queue.rs` › `confirm_reported` | sea-write | queue |
| `src-tauri/crates/core/src/agent/queue.rs` › `hold` | sea-write | queue |
| `src-tauri/crates/core/src/agent/queue.rs` › `steer` | sea-write | — |
| `src-tauri/crates/core/src/agent/queue.rs` › `steer` | sea-write | — |
| `src-tauri/crates/core/src/agent/queue.rs` › `steer` | sea-write | — |
| `src-tauri/crates/core/src/agent/queue/native.rs` › `take_one` | sea-write | audit, conversation, memory, message, model_config, model_profile, provider, queue |
| `src-tauri/crates/core/src/agent/skills.rs` › `seed_builtin_bindings` | sea-write | preference, skill_binding |
| `src-tauri/crates/core/src/agent/skills.rs` › `sync_index` | sea-write | skill |
| `src-tauri/crates/core/src/agent/sub_agent_runner.rs` › `open_conversation` | sea-write | audit, conversation, memory, message, model_config, model_profile, provider, turn |
| `src-tauri/crates/core/src/agent/sub_agent_runner.rs` › `resolve_model` | sea-read | cached_model, model_config, provider |
| `src-tauri/crates/core/src/agent/todo_context.rs` › `plan_todo_injection` | sea-read | todo |
| `src-tauri/crates/core/src/agent/tool_set.rs` › `reconcile` | sea-write | conversation, conversation_tool, message |
| `src-tauri/crates/core/src/agent/turn_config.rs` › `resolve_on` | sea-read | plan, plan_review, skill_binding |
| `src-tauri/crates/core/src/agent/turn_record.rs` › `begin_triggered` | sea-write | turn |
| `src-tauri/crates/core/src/agent/turn_record.rs` › `finish` | sea-write | turn |
| `src-tauri/crates/core/src/agent/turn_record.rs` › `note_phase` | sea-write | turn |
| `src-tauri/crates/core/src/background.rs` › `claim` | sea-write | background_task, conversation, message |
| `src-tauri/crates/core/src/background.rs` › `run` | sea-write | background_task |
| `src-tauri/crates/core/src/background.rs` › `start` | sea-write | background_task |
| `src-tauri/crates/core/src/board_collab.rs` › `close_review` | sea-write | board_task_review |
| `src-tauri/crates/core/src/board_collab.rs` › `deliver_and_wake` | sea-write | conversation, message |
| `src-tauri/crates/core/src/board_collab.rs` › `deliver_and_wake` | sea-write | queue, queued_prompt_context_item |
| `src-tauri/crates/core/src/board_collab.rs` › `flush_pending_attach_context` | sea-write | board_task, conversation, message, project |
| `src-tauri/crates/core/src/board_collab.rs` › `request_review` | sea-write | assistant, board_task_review, conversation |
| `src-tauri/crates/core/src/board_collab.rs` › `request_review` | sea-write | board_task_review |
| `src-tauri/crates/core/src/board_collab.rs` › `request_review` | sea-write | board_task_review |
| `src-tauri/crates/core/src/board_collab.rs` › `submit_review` | sea-write | board_task, board_task_review |
| `src-tauri/crates/core/src/board_collab.rs` › `submit_review` | sea-write | board_task_review |
| `src-tauri/crates/core/src/bootstrap.rs` › `bootstrap_with_secrets` | sea-write | assistant |
| `src-tauri/crates/core/src/bootstrap.rs` › `bootstrap_with_secrets` | sea-write | assistant, provider |
| `src-tauri/crates/core/src/bootstrap.rs` › `bootstrap_with_secrets` | sea-write | notification |
| `src-tauri/crates/core/src/bootstrap.rs` › `startup_recovery` | sea-write | background_task |
| `src-tauri/crates/core/src/bootstrap.rs` › `startup_recovery` | sea-write | memory |
| `src-tauri/crates/core/src/bootstrap.rs` › `startup_recovery` | sea-write | memory |
| `src-tauri/crates/core/src/bootstrap.rs` › `startup_recovery` | sea-write | memory |
| `src-tauri/crates/core/src/bootstrap.rs` › `startup_recovery` | sea-write | plan_review |
| `src-tauri/crates/core/src/bootstrap.rs` › `startup_recovery` | sea-write | plan_review |
| `src-tauri/crates/core/src/bootstrap.rs` › `startup_recovery` | sea-write | queue, turn |
| `src-tauri/crates/core/src/db/sea/ops/message.rs` › `audit_copy` | sea-nested | audit, memory, model_config, model_profile, provider |
| `src-tauri/crates/core/src/db/sea/ops/plan_review.rs` › `(顶层)` | sea-read | — |
| `src-tauri/crates/core/src/db/sea/ops/plan_review.rs` › `(顶层)` | sea-write | — |
| `src-tauri/crates/core/src/db/sea/ops/plan_review.rs` › `append_assistant_revision` | sea-nested | plan_review |
| `src-tauri/crates/core/src/db/sea/ops/plan_review.rs` › `backfill_legacy_artifacts` | sea-nested | plan_review |
| `src-tauri/crates/core/src/db/sea/ops/plan_review.rs` › `backfill_legacy_artifacts` | sea-nested | — |
| `src-tauri/crates/core/src/db/sea/ops/plan_review.rs` › `create_or_resume_document` | sea-nested | plan_review |
| `src-tauri/crates/core/src/db/sea/ops/plan_review.rs` › `decide_review` | sea-nested | conversation, plan_review |
| `src-tauri/crates/core/src/db/sea/ops/plan_review.rs` › `discard_review_draft` | sea-nested | plan_review |
| `src-tauri/crates/core/src/db/sea/ops/plan_review.rs` › `orphan_pending_reviews` | sea-nested | — |
| `src-tauri/crates/core/src/db/sea/ops/plan_review.rs` › `orphan_review` | sea-nested | plan_review |
| `src-tauri/crates/core/src/db/sea/ops/plan_review.rs` › `save_review_draft` | sea-nested | plan_review |
| `src-tauri/crates/core/src/db/sea/ops/plan_review.rs` › `submit_head_for_review` | sea-nested | plan_review |
| `src-tauri/crates/core/src/db/sea/ops/queue.rs` › `take_next` | sea-nested | audit, memory, message, model_config, model_profile, provider, queue |
| `src-tauri/crates/core/src/db/sea/ops/usage.rs` › `(顶层)` | sea-read | — |
| `src-tauri/crates/core/src/db/sea/ops/usage.rs` › `(顶层)` | sea-read | — |
| `src-tauri/crates/core/src/db/sql.rs` › `diagnostic_read_query` | sea-read | — |
| `src-tauri/crates/core/src/db/sql.rs` › `diagnostic_write_statement` | sea-write | — |
| `src-tauri/crates/core/src/hooks/mod.rs` › `migrate_legacy_token` | sea-write | preference |
| `src-tauri/crates/core/src/hooks/mod.rs` › `save_config` | sea-write | preference |
| `src-tauri/crates/core/src/hooks/review.rs` › `load_history` | sea-read | conversation, message |
| `src-tauri/crates/core/src/hooks/review.rs` › `write_round` | sea-write | audit, conversation, memory, message, model_config, model_profile, project, provider, turn |
| `src-tauri/crates/core/src/journal/capture.rs` › `command_bracket` | sea-write | journal |
| `src-tauri/crates/core/src/journal/capture.rs` › `record` | sea-write | journal |
| `src-tauri/crates/core/src/journal/capture.rs` › `settle_command_bracket` | sea-write | journal |
| `src-tauri/crates/core/src/mcp/credentials.rs` › `migrate_plaintext_credentials` | sea-write | mcp_server |
| `src-tauri/crates/core/src/media/runner.rs` › `cancel` | sea-write | media_generation |
| `src-tauri/crates/core/src/media/runner.rs` › `create_queued_row` | sea-write | media_generation |
| `src-tauri/crates/core/src/media/runner.rs` › `delete` | sea-write | media_generation |
| `src-tauri/crates/core/src/media/runner.rs` › `resolve_candidates` | sea-read | model_profile, provider |
| `src-tauri/crates/core/src/media/runner.rs` › `run_video_attempt` | sea-write | media_generation |
| `src-tauri/crates/core/src/media/runner.rs` › `update_progress` | sea-write | media_generation |
| `src-tauri/crates/core/src/notify/mod.rs` › `check_usage` | sea-read | model_config, usage |
| `src-tauri/crates/core/src/notify/mod.rs` › `clear` | sea-write | notification |
| `src-tauri/crates/core/src/notify/mod.rs` › `raise_and_dispatch` | sea-write | notification |
| `src-tauri/crates/core/src/notify/mod.rs` › `raise_and_dispatch` | sea-write | notification |
| `src-tauri/crates/core/src/notify/mod.rs` › `record_attempt` | sea-write | notification |
| `src-tauri/crates/core/src/notify/mod.rs` › `save_config` | sea-write | preference |
| `src-tauri/crates/core/src/plan_files.rs` › `mark_applied` | sea-write | plan_review |
| `src-tauri/crates/core/src/plan_files.rs` › `mark_conflict` | sea-write | plan_review |
| `src-tauri/crates/core/src/plan_files.rs` › `reconcile_document_inner` | sea-write | plan_review |
| `src-tauri/crates/core/src/provider/models_dev.rs` › `apply_batch` | sea-write | model_price, model_profile |
| `src-tauri/crates/core/src/provider/models_dev.rs` › `apply` | sea-write | model_price, model_profile |
| `src-tauri/crates/core/src/provider/models_dev.rs` › `fill_one` | sea-write | model_price, model_profile |
| `src-tauri/crates/core/src/provider/models_dev.rs` › `preview_batch` | sea-read | model_price |
| `src-tauri/crates/core/src/provider/models_dev.rs` › `set_auto_sync_enabled` | sea-write | preference |
| `src-tauri/crates/core/src/provider/models_dev.rs` › `sync_auto_with_transport` | sea-write | preference |
| `src-tauri/crates/core/src/provider/models_dev.rs` › `sync_manual_with_transport` | sea-write | preference |
| `src-tauri/crates/core/src/remote_agent/reconcile.rs` › `reconcile_conversation` | sea-write | audit, conversation, memory, message, model_config, model_profile, provider, remote_agent_session |
| `src-tauri/crates/core/src/remote_agent/registry.rs` › `open_session` | sea-write | conversation, remote_agent_session |
| `src-tauri/crates/core/src/remote_agent/registry.rs` › `open_session` | sea-write | remote_agent_session |
| `src-tauri/crates/core/src/remote_agent/session.rs` › `finish_turn` | sea-write | turn |
| `src-tauri/crates/core/src/remote_agent/session.rs` › `handle_event` | sea-write | conversation |
| `src-tauri/crates/core/src/remote_agent/session.rs` › `on_assistant_round_complete` | sea-write | remote_agent_session |
| `src-tauri/crates/core/src/remote_agent/session.rs` › `on_message_appended` | sea-write | remote_agent_session |
| `src-tauri/crates/core/src/remote_agent/session.rs` › `on_server_tool_result` | sea-write | remote_agent_session |
| `src-tauri/crates/core/src/remote_agent/session.rs` › `on_turn_paused` | sea-write | turn |
| `src-tauri/crates/core/src/remote_agent/session.rs` › `send_prompt` | sea-write | audit, conversation, memory, message, model_config, model_profile, provider, turn |
| `src-tauri/crates/core/src/sandbox.rs` › `load` | sea-read | — |
| `src-tauri/crates/core/src/tools/memory.rs` › `execute` | sea-write | memory |
| `src-tauri/crates/core/src/tools/memory.rs` › `execute` | sea-write | memory |
| `src-tauri/crates/core/src/tools/read_conversation.rs` › `execute` | sea-read | conversation, message, message_context_item |
| `src-tauri/crates/core/src/tools/redaction.rs` › `execute` | sea-write | redaction_rule |
| `src-tauri/crates/core/src/tools/redaction.rs` › `execute` | sea-write | redaction_rule |
| `src-tauri/crates/core/src/tools/skill.rs` › `execute` | sea-read | skill_binding |
| `src-tauri/crates/core/src/tools/todo.rs` › `execute` | sea-write | plan, todo |
| `src-tauri/crates/core/src/tools/usage.rs` › `execute` | sea-read | model_config, usage |
| `src-tauri/crates/core/src/workspace/mod.rs` › `configured_dir` | sea-read | acp_session, board_task, board_task_review, conversation, project, remote_agent_session |
| `src-tauri/crates/meridiand/src/apply.rs` › `apply` | sea-write | notification |
| `src-tauri/crates/meridiand/src/apply.rs` › `apply` | sea-write | notification |
| `src-tauri/crates/meridiand/src/apply.rs` › `apply` | sea-write | provider |
| `src-tauri/crates/meridiand/src/apply.rs` › `apply` | sea-write | provider |
| `src-tauri/crates/meridiand/src/apply.rs` › `claim_data_dir` | sea-write | preference, provider |
| `src-tauri/src/commands/acp.rs` › `create_acp_agent_with_services` | sea-write | acp_agent |
| `src-tauri/src/commands/acp.rs` › `create_acp_agent_with_services` | sea-write | acp_agent |
| `src-tauri/src/commands/acp.rs` › `delete_acp_agent_with_services` | sea-write | acp_agent |
| `src-tauri/src/commands/acp.rs` › `update_acp_agent_with_services` | sea-write | acp_agent |
| `src-tauri/src/commands/approval.rs` › `resolve_live_approval` | sea-read | preference |
| `src-tauri/src/commands/approval.rs` › `resolve_live_approval` | sea-write | preference |
| `src-tauri/src/commands/assistant.rs` › `create_assistant` | sea-write | assistant |
| `src-tauri/src/commands/assistant.rs` › `delete_assistant` | sea-write | assistant, conversation |
| `src-tauri/src/commands/assistant.rs` › `update_assistant` | sea-write | assistant, conversation, model_config, model_profile |
| `src-tauri/src/commands/board.rs` › `attach` | sea-write | acp_session, board_task, board_task_review, conversation, message, project |
| `src-tauri/src/commands/board.rs` › `create` | sea-write | board_task, project |
| `src-tauri/src/commands/board.rs` › `delete_board_review_config` | sea-write | board_task_review |
| `src-tauri/src/commands/board.rs` › `delete` | sea-write | board_task, board_task_review, conversation |
| `src-tauri/src/commands/board.rs` › `remove_worktree` | sea-write | board_task |
| `src-tauri/src/commands/board.rs` › `set_review_config` | sea-write | board_task_review, project, provider |
| `src-tauri/src/commands/board.rs` › `start` | sea-write | assistant, board_task, conversation |
| `src-tauri/src/commands/board.rs` › `start` | sea-write | board_task |
| `src-tauri/src/commands/board.rs` › `start` | sea-write | conversation |
| `src-tauri/src/commands/board.rs` › `update_board_task` | sea-write | board_task |
| `src-tauri/src/commands/chat.rs` › `chat_inner` | sea-nested | audit, memory, model_config, model_profile, provider |
| `src-tauri/src/commands/chat.rs` › `chat_inner` | sea-read | acp_session, assistant, board_task, board_task_review, conversation, message, project, remote_agent_session |
| `src-tauri/src/commands/chat.rs` › `chat_inner` | sea-read | cached_model, mcp_server, model_config, plan, plan_review, preference, provider, skill_binding |
| `src-tauri/src/commands/chat.rs` › `chat_inner` | sea-read | conversation, message |
| `src-tauri/src/commands/chat.rs` › `chat_inner` | sea-write | audit, conversation, memory, model_config, model_profile, provider |
| `src-tauri/src/commands/chat.rs` › `chat_inner` | sea-write | audit, memory, message, message_context_item, model_config, model_profile, provider, queue, queued_prompt_context_item |
| `src-tauri/src/commands/chat.rs` › `chat_inner` | sea-write | message, turn |
| `src-tauri/src/commands/chat.rs` › `read_plan` | sea-read | plan_review |
| `src-tauri/src/commands/chat.rs` › `read_plan` | sea-write | plan_review |
| `src-tauri/src/commands/chat.rs` › `rebuild` | sea-read | mcp_server, plan, plan_review, preference, skill_binding |
| `src-tauri/src/commands/chat.rs` › `submit_plan` | sea-write | plan_review |
| `src-tauri/src/commands/chat.rs` › `submit_plan` | sea-write | plan_review |
| `src-tauri/src/commands/chat.rs` › `submit_plan` | sea-write | plan_review |
| `src-tauri/src/commands/chat.rs` › `update_plan` | sea-write | plan_review |
| `src-tauri/src/commands/chat.rs` › `update_plan` | sea-write | plan_review |
| `src-tauri/src/commands/composer_draft.rs` › `delete_draft` | sea-write | composer_draft |
| `src-tauri/src/commands/composer_draft.rs` › `read_draft` | sea-read | composer_draft, conversation |
| `src-tauri/src/commands/composer_draft.rs` › `write_draft` | sea-write | composer_draft |
| `src-tauri/src/commands/conversation.rs` › `apply_conversation_update` | sea-write | conversation |
| `src-tauri/src/commands/conversation.rs` › `assemble_system_prompt` | sea-read | cached_model, mcp_server, model_config, plan, plan_review, preference, provider, skill_binding |
| `src-tauri/src/commands/conversation.rs` › `create_conversation` | sea-write | assistant, conversation |
| `src-tauri/src/commands/conversation.rs` › `delete_conversation_inner` | sea-write | board_task, board_task_review, conversation |
| `src-tauri/src/commands/conversation.rs` › `delete_conversation_tree` | sea-write | conversation |
| `src-tauri/src/commands/conversation.rs` › `get_conversation_context_inner` | sea-read | assistant, conversation, message, message_context_item, project |
| `src-tauri/src/commands/conversation.rs` › `invoke_conversation_compaction` | sea-read | assistant, conversation |
| `src-tauri/src/commands/conversation.rs` › `prepare_conversation_trees_delete` | sea-read | conversation |
| `src-tauri/src/commands/conversation.rs` › `reset_prefix_bound_thinking` | sea-write | message |
| `src-tauri/src/commands/conversation.rs` › `search_conversations` | sea-read | conversation |
| `src-tauri/src/commands/logs.rs` › `set_log_level` | sea-write | preference |
| `src-tauri/src/commands/mcp.rs` › `create_mcp_server_with_services` | sea-write | mcp_server |
| `src-tauri/src/commands/mcp.rs` › `create_mcp_server_with_services` | sea-write | mcp_server |
| `src-tauri/src/commands/mcp.rs` › `delete_mcp_server_with_services` | sea-write | mcp_server |
| `src-tauri/src/commands/mcp.rs` › `list_mcp_tools` | sea-read | mcp_server, preference |
| `src-tauri/src/commands/mcp.rs` › `set_mcp_approved_always_tools` | sea-write | mcp_server |
| `src-tauri/src/commands/mcp.rs` › `set_mcp_default_policy` | sea-write | preference |
| `src-tauri/src/commands/mcp.rs` › `set_mcp_server_policy_with_services` | sea-write | mcp_server |
| `src-tauri/src/commands/mcp.rs` › `set_mcp_tool_enabled` | sea-write | mcp_server |
| `src-tauri/src/commands/mcp.rs` › `set_mcp_tool_policy` | sea-write | mcp_server |
| `src-tauri/src/commands/mcp.rs` › `update_mcp_server_with_services` | sea-write | mcp_server |
| `src-tauri/src/commands/memory.rs` › `create_memory` | sea-write | memory |
| `src-tauri/src/commands/memory.rs` › `delete_memories` | sea-write | memory |
| `src-tauri/src/commands/memory.rs` › `delete_memories` | sea-write | memory |
| `src-tauri/src/commands/memory.rs` › `delete_memory_subject` | sea-write | memory |
| `src-tauri/src/commands/memory.rs` › `restore_memories` | sea-write | memory |
| `src-tauri/src/commands/memory.rs` › `update_memory_subject` | sea-write | memory |
| `src-tauri/src/commands/memory.rs` › `update_memory` | sea-write | memory |
| `src-tauri/src/commands/message.rs` › `delete_message` | sea-write | message |
| `src-tauri/src/commands/message.rs` › `export_conversation` | sea-read | assistant, conversation, message |
| `src-tauri/src/commands/message.rs` › `read_message_context_item` | sea-read | conversation, message, message_context_item |
| `src-tauri/src/commands/message.rs` › `read_once` | sea-read | acp_session_notice, conversation, message, message_context_item, model_config, plan_review, turn, usage |
| `src-tauri/src/commands/message.rs` › `switch_message_branch` | sea-write | message |
| `src-tauri/src/commands/message.rs` › `update_message_rating` | sea-write | message |
| `src-tauri/src/commands/model_config.rs` › `attach_model_deployment` | sea-write | conversation, model_config, model_profile, provider |
| `src-tauri/src/commands/model_config.rs` › `create_logical_model` | sea-write | model_profile |
| `src-tauri/src/commands/model_config.rs` › `delete_logical_model` | sea-write | conversation, model_profile |
| `src-tauri/src/commands/model_config.rs` › `delete_model_config` | sea-write | conversation, model_config, model_profile |
| `src-tauri/src/commands/model_config.rs` › `delete_model_deployment` | sea-write | conversation, model_config |
| `src-tauri/src/commands/model_config.rs` › `get_model_config` | sea-read | model_config, model_profile |
| `src-tauri/src/commands/model_config.rs` › `list_logical_models` | sea-read | model_profile, provider |
| `src-tauri/src/commands/model_config.rs` › `list_model_configs` | sea-read | model_config, model_profile |
| `src-tauri/src/commands/model_config.rs` › `list_model_profiles` | sea-read | model_profile |
| `src-tauri/src/commands/model_config.rs` › `set_model_config_inner` | sea-write | conversation, model_config, model_profile, provider |
| `src-tauri/src/commands/model_config.rs` › `switch_model_deployment_profile` | sea-write | model_config, model_profile, provider |
| `src-tauri/src/commands/model_config.rs` › `update_logical_model` | sea-write | model_profile |
| `src-tauri/src/commands/model_config.rs` › `update_model_deployment` | sea-write | model_config, model_profile, provider |
| `src-tauri/src/commands/notify.rs` › `create_notification_webhook` | sea-write | notification |
| `src-tauri/src/commands/notify.rs` › `delete_notification_webhook` | sea-write | notification |
| `src-tauri/src/commands/notify.rs` › `update_notification_webhook` | sea-write | notification |
| `src-tauri/src/commands/plan_review.rs` › `delete_plan_review_draft` | sea-write | plan_review |
| `src-tauri/src/commands/plan_review.rs` › `get_plan_review` | sea-read | plan_review |
| `src-tauri/src/commands/plan_review.rs` › `resolve_plan_file_conflict` | sea-read | plan_review |
| `src-tauri/src/commands/plan_review.rs` › `resolve_plan_file_conflict` | sea-write | plan_review |
| `src-tauri/src/commands/plan_review.rs` › `set_plan_review_draft` | sea-write | plan_review |
| `src-tauri/src/commands/plan_review.rs` › `spawn_acp_clear_context_implementation` | sea-write | acp_session |
| `src-tauri/src/commands/plan_review.rs` › `submit_plan_review_decision_inner` | sea-read | plan_review |
| `src-tauri/src/commands/plan_review.rs` › `submit_plan_review_decision_inner` | sea-write | conversation, plan_review |
| `src-tauri/src/commands/plan_review.rs` › `submit_plan_review_decision_inner` | sea-write | plan_review |
| `src-tauri/src/commands/preference.rs` › `refresh_auto_review_ready_flag` | sea-read | preference |
| `src-tauri/src/commands/preference.rs` › `set_preference` | sea-write | preference |
| `src-tauri/src/commands/project.rs` › `create_project` | sea-write | project |
| `src-tauri/src/commands/project.rs` › `delete_project` | sea-write | board_task, conversation, memory, project |
| `src-tauri/src/commands/project.rs` › `update_project` | sea-write | conversation, project |
| `src-tauri/src/commands/provider.rs` › `cached_models_for` | sea-read | cached_model, provider |
| `src-tauri/src/commands/provider.rs` › `create_provider` | sea-write | provider |
| `src-tauri/src/commands/provider.rs` › `delete_provider` | sea-write | conversation, provider |
| `src-tauri/src/commands/provider.rs` › `get_provider_capabilities` | sea-read | model_config, model_profile, provider |
| `src-tauri/src/commands/provider.rs` › `list_provider_models` | sea-write | cached_model |
| `src-tauri/src/commands/provider.rs` › `list_provider_models` | sea-write | cached_model |
| `src-tauri/src/commands/provider.rs` › `set_provider_key` | sea-write | cached_model, conversation |
| `src-tauri/src/commands/provider.rs` › `update_provider` | sea-write | cached_model, conversation, provider |
| `src-tauri/src/commands/queue.rs` › `create_queued_prompt` | sea-write | queue, queued_prompt_context_item |
| `src-tauri/src/commands/queue.rs` › `delete_queued_prompt` | sea-write | queue |
| `src-tauri/src/commands/queue.rs` › `set_queued_prompt_order` | sea-write | queue |
| `src-tauri/src/commands/queue.rs` › `start_queued_prompts` | sea-write | queue |
| `src-tauri/src/commands/queue.rs` › `update_queued_prompt` | sea-write | queue, queued_prompt_context_item |
| `src-tauri/src/commands/skill.rs` › `create_skill` | sea-write | skill |
| `src-tauri/src/commands/skill.rs` › `delete_skill` | sea-write | skill |
| `src-tauri/src/commands/skill.rs` › `set_skill_binding` | sea-write | skill_binding |
| `src-tauri/src/commands/skill.rs` › `update_skill` | sea-write | skill |
| `src-tauri/src/commands/todo.rs` › `get_todo_list` | sea-read | todo |
| `src-tauri/src/commands/tool_system.rs` › `create_custom_tool` | sea-write | custom_tool |
| `src-tauri/src/commands/tool_system.rs` › `delete_custom_tool` | sea-write | custom_tool |
| `src-tauri/src/commands/tool_system.rs` › `update_custom_tool` | sea-write | custom_tool |
| `src-tauri/src/commands/usage.rs` › `get_usage_cache_misses` | sea-read | usage |
| `src-tauri/src/commands/usage.rs` › `get_usage_report` | sea-read | model_config, usage |
| `src-tauri/src/commands/usage.rs` › `list_usage_gaps` | sea-read | model_config, usage |
| `src-tauri/src/commands/user_command.rs` › `get_user_command_result` | sea-read | message, message_context_item |
| `src-tauri/src/commands/user_command.rs` › `persist_result` | sea-write | message_context_item |
| `src-tauri/src/commands/user_command.rs` › `prepare` | sea-write | audit, conversation, memory, message, message_context_item, model_config, model_profile, provider |
| `src-tauri/src/desktop_voice_assist.rs` › `save_config` | sea-write | preference |
| `src-tauri/src/platform.rs` › `save_saf_roots` | sea-write | preference |
| `src-tauri/src/remote/mod.rs` › `migrate_legacy_token` | sea-write | preference |
| `src-tauri/src/remote/mod.rs` › `save_config` | sea-write | preference |
| `src-tauri/src/voice_assist.rs` › `resolve_or_create_assist_conversation` | sea-write | assistant, conversation, preference |
| `src-tauri/src/voice_assist.rs` › `route_utterance` | sea-write | queue, queued_prompt_context_item |
