use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use crate::ServicesExt;
use crate::commands::model_config::RequiredNullable;
use meridian_core::agent::engine;
use meridian_core::agent::turn_record;
use meridian_core::agent::{
    CompactCircuitBreaker, CompactOptions, TokenBudget, build_file_access, build_messages_with_context_items,
    do_compact_with_options, file_access_prompt, instruction_budget, load_project_instructions, persist_todo_injection,
    persisted_user_message, plan_todo_injection, resolve_file_uris_in_messages, resolve_sticker_parts_in_messages,
    trailing_with_memory, trim_to_context_limit,
};
use meridian_core::db;
use meridian_core::db::entity::assistant;
use meridian_core::db::models::turn::{ERROR_LOOP_DETECTED, TurnPhase, TurnStatus};
use meridian_core::events::{
    ChatStopReason, ChatStreamEvent, CompactDoneEvent, CompactOutcome, CompactStartEvent, CompactTrigger,
};
use meridian_core::provider;
use meridian_core::provider::{ChatMessage, ChatParams};
use meridian_core::services::Services;
use meridian_core::tools;
use meridian_core::turn::{TurnLease, TurnOrigin};
use meridian_core::util::{now_ms, take_bytes_at_char_boundary};

/// Where a conversation's title request goes, and what its ledger row names.
///
/// `model` is what the request asks for and `ledger_model` the configured id the
/// row records — the same split the turn itself keeps.
struct TitleWriter<'a> {
    provider: &'a dyn provider::ChatProvider,
    max_tokens: Option<i32>,
    model: String,
    provider_id: &'a str,
    provider_name: &'a str,
    ledger_model: &'a str,
}

/// Everything a mid-turn mode switch needs that the loop does not carry.
///
/// Held for the whole turn rather than assembled at the switch, because by then
/// the ingredients are two hundred lines behind: the assistant row and its
/// resolved persona are read before the first request, and threading four more
/// values through the loop to reach one branch is what the port exists to avoid.
struct PlanTransitions {
    services: Services,
    registry: Arc<tools::ToolRegistry>,
    assistant: Option<assistant::Model>,
    conversation_id: String,
    project_id: Option<String>,
    persona: String,
    context_blocks: Vec<String>,
    /// Carried rather than re-read. This rebuilds the tool set mid-turn, so a
    /// check made only where the turn was set up would be undone by the first
    /// mode switch.
    supports_tools: bool,
    /// Same reason again. Re-reading it here would let a mode switch hand out —
    /// or take away — the ability to delegate, and change which models it may
    /// reach, in the middle of a turn.
    sub_agents: meridian_core::agent::sub_agents::SubAgentCatalog,
    /// And once more. This rebuilds the tool set, so a suppression applied only
    /// where the turn was set up is undone by the first mode switch — handing
    /// back a local `web_search` to sit beside the provider-side one.
    server_tools: Vec<provider::ServerToolKind>,
    /// The shell line in the base prompt, carried for the same reason: a mode
    /// switch that rebuilt the prompt without it would tell the model nothing
    /// about where its commands run for the rest of the turn.
    command_shell: Option<meridian_core::tools::command_shell::CommandShell>,
}

fn select_turn_setting<T>(origin: TurnOrigin, explicit: Option<T>, conversation_default: Option<T>) -> Option<T> {
    if origin == TurnOrigin::PlanReview {
        explicit
    } else {
        explicit.or(conversation_default)
    }
}

async fn load_message_context_items(
    db: &db::sea::cap::Db,
    context: &db::sea::ops::message::ActiveContext,
) -> Result<std::collections::HashMap<String, Vec<db::entity::message_context_item::Model>>, String> {
    let ids = context
        .path
        .iter()
        .map(|message| message.id.clone())
        .collect::<Vec<_>>();
    db::sea::ops::message_context_item::list_for_messages(db, &ids)
        .await
        .map_err(|e| e.to_string())
}

/// Whether `do_compact` has anything to split: two rows it counts — something
/// to summarise and an anchor to keep — not counting the frozen context rows
/// (memory, checklist, catalogs, tool notices) it lifts aside.
fn compaction_can_split(path: &[meridian_core::db::entity::message::Model]) -> bool {
    path.iter().filter(|m| m.role != "context").count() >= 2
}

/// `trailing_with_memory` plus the `@` references and `!` results attached to
/// this message, spliced in right after it — where the stored context items are
/// replayed from on the next turn.
fn trailing_with_user_context(
    memory: Option<&str>,
    todo: Option<&str>,
    interrupted: Option<&str>,
    user: Option<ChatMessage>,
    roster: Option<&str>,
    context: &[meridian_core::workspace::reference::PreparedContextItem],
) -> Vec<ChatMessage> {
    let mut trailing = trailing_with_memory(memory, todo, interrupted, user, roster);
    let user = trailing
        .iter()
        .rposition(|message| matches!(message.origin, provider::MessageOrigin::LegacyUser))
        .unwrap_or(trailing.len().saturating_sub(1));
    let injected = context.iter().map(|item| {
        ChatMessage::user_provided_context(&meridian_core::workspace::reference::render_context_item(
            item.kind,
            item.display_path.as_deref(),
            item.line_start,
            item.line_end,
            &item.content,
            item.truncated != 0,
        ))
    });
    trailing.splice(user + 1..user + 1, injected);
    trailing
}

fn reference_tool_context(
    working_directory: Option<String>,
    file_access: tools::FileAccess,
    cancel: tokio_util::sync::CancellationToken,
) -> tools::ToolContext {
    tools::ToolContext {
        working_directory,
        shell: tools::ShellType::default_for_platform(),
        file_access,
        project_id: None,
        conversation_id: None,
        turn_id: None,
        assistant_id: None,
        db: None,
        #[cfg(not(target_os = "android"))]
        sandbox_policy: meridian_core::sandbox::CommandSandbox::UNCONFINED,
        #[cfg(not(target_os = "android"))]
        background: None,
        tool_secrets: Default::default(),
        cancel,
        journal: None,
    }
}

#[async_trait::async_trait]
impl meridian_core::agent::engine::Transitions for PlanTransitions {
    async fn rebuild(
        &self,
        mode: &'static meridian_core::agent::modes::ModeSpec,
    ) -> Result<Result<meridian_core::agent::turn_config::TurnConfig, String>, String> {
        // Read here rather than reused from the top of the turn: a server that
        // finished connecting since then belongs in the tool set the user just
        // agreed to.
        let registry = self.registry.clone();
        let services = self.services.clone();
        let plugin_mixins = self.services.snapshot_plugin_mixins();
        let persona = self.persona.clone();
        let context_blocks = self.context_blocks.clone();
        let supports_tools = self.supports_tools;
        let server_tools = self.server_tools.clone();
        let sub_agents = self.sub_agents.clone();
        let command_shell = self.command_shell;
        let assistant = self.assistant.clone();
        let conversation_id = self.conversation_id.clone();
        let project_id = self.project_id.clone();
        self.services
            .db
            .read(async |tx| {
                let global_policy = match meridian_core::mcp::policy::read_global_default(tx).await {
                    Ok(policy) => policy,
                    Err(error) => return Ok::<_, db::sea::DbErr>(Err(error)),
                };
                let mcp_servers = db::sea::ops::mcp_server::list(tx).await?;
                let mcp_tools = services.mcp.declared_tools(
                    &mcp_servers,
                    global_policy,
                    meridian_core::agent::hooks::ToolScope::LocalOnly,
                );
                let character = crate::character::DesktopCharacter::assemble(crate::character::DesktopCharacterSpec {
                    persona,
                    context_blocks,
                    // This type exists to answer the question, so the answer is yes.
                    mode: meridian_core::agent::modes::Modes::Switchable(mode),
                    supports_tools,
                    server_tools,
                    // The turn's own, carried rather than resolved again.
                    sub_agents: Some(sub_agents),
                    mcp_tools,
                    command_shell,
                    plugin_mixins,
                });
                let input = meridian_core::agent::turn_config::TurnConfigResolveRequest {
                    assistant,
                    conversation_id,
                    project_id,
                    character,
                };
                Ok(meridian_core::agent::turn_config::resolve(tx, &registry, input).await)
            })
            .await
            .map_err(|e| e.to_string())
    }

    async fn read_plan(&self) -> Result<meridian_core::agent::engine::PlanReadResult, String> {
        use meridian_core::db::entity::plan_materialization::PlanMaterializationState;
        use meridian_core::db::sea::ops::plan_review as plan_ops;

        let db = &self.services.db;
        let now = now_ms();
        let document = db
            .write(async |tx| plan_ops::create_or_resume_document(tx, &self.conversation_id, now).await)
            .await
            .map_err(|error| error.to_string())?;
        let report = self
            .services
            .plan_files
            .reconcile_document(db, &document.id, now)
            .await
            .map_err(|error| error.to_string())?;
        let (head, latest) = db
            .read(async |tx| {
                let head = plan_ops::get_head_revision(tx, &document.id).await?;
                let latest = plan_ops::latest_materialization(tx, &document.id).await?;
                Ok::<_, plan_ops::PlanReviewStoreError>((head, latest))
            })
            .await
            .map_err(|error| error.to_string())?;
        let state = match report.conflict {
            Some(_) => PlanMaterializationState::Conflict,
            None => latest.map_or(PlanMaterializationState::Applied, |row| row.state),
        };
        let (content, sha256) = match head {
            Some(revision) => (revision.content_markdown, revision.content_sha256),
            None => {
                let content = String::new();
                let sha256 = plan_ops::markdown_sha256(&content);
                (content, sha256)
            }
        };
        Ok(meridian_core::agent::engine::PlanReadResult {
            content,
            generation: document.working_generation,
            sha256,
            file_sync_state: state,
        })
    }

    async fn update_plan(
        &self,
        request: meridian_core::agent::engine::UpdatePlanRequest,
    ) -> Result<meridian_core::agent::engine::PlanUpdateResult, String> {
        use meridian_core::db::entity::plan_review_session::PlanReviewState;
        use meridian_core::db::sea::ops::plan_review as plan_ops;

        let db = &self.services.db;
        let files = &self.services.plan_files;
        let now = now_ms();
        let document = db
            .write(async |tx| plan_ops::create_or_resume_document(tx, &self.conversation_id, now).await)
            .await
            .map_err(|error| error.to_string())?;
        let report = files
            .reconcile_document(db, &document.id, now)
            .await
            .map_err(|error| error.to_string())?;
        if report.conflict.is_some() {
            return Err("plan.md is in conflict; restore the database copy before updating it".into());
        }
        // The base check, the patch and the append in one write: the append's
        // generation and head CAS would refuse a moved base anyway, but here
        // the refusal says what moved.
        let appended = db
            .write(async |tx| {
                let document = plan_ops::get_document(tx, &document.id)
                    .await
                    .map_err(|error| error.to_string())?;
                let head = plan_ops::get_head_revision(tx, &document.id)
                    .await
                    .map_err(|error| error.to_string())?;
                let current_sha = head
                    .as_ref()
                    .map(|revision| revision.content_sha256.clone())
                    .unwrap_or_else(|| plan_ops::markdown_sha256(""));
                if document.working_generation != request.base_generation || current_sha != request.base_sha256 {
                    return Err(format!(
                        "stale plan base: current generation is {} and current SHA-256 is {}; call read_plan and regenerate the patch",
                        document.working_generation, current_sha
                    )
                    .into());
                }
                let content = meridian_core::tools::apply_patch::apply_plan_patch(
                    head.as_ref().map(|revision| revision.content_markdown.as_str()),
                    &request.patch,
                )?;
                let responding_to_suggestion_revision_id = plan_ops::list_reviews(tx, &document.id)
                    .await
                    .map_err(|error| error.to_string())?
                    .into_iter()
                    .rev()
                    .find_map(|review| {
                        (review.state == PlanReviewState::ChangesRequested
                            && head
                                .as_ref()
                                .is_some_and(|current| current.id == review.submitted_revision_id))
                            .then_some(review.suggestion_revision_id)
                            .flatten()
                    });
                plan_ops::append_assistant_revision(
                    tx,
                    &plan_ops::PlanRevisionAppend {
                        document_id: &document.id,
                        expected_generation: request.base_generation,
                        expected_head_sha256: head.as_ref().map(|revision| revision.content_sha256.as_str()),
                        content_markdown: &content,
                        patch: &request.patch,
                        source_message_id: Some(&request.source_message_id),
                        source_call_id: Some(&request.source_call_id),
                        responding_to_suggestion_revision_id: responding_to_suggestion_revision_id.as_deref(),
                        now,
                    },
                )
                .await
            })
            .await
            .map_err(|error: plan_ops::PlanReviewStoreError| error.to_string())?;
        let materialized = files
            .reconcile_document(db, &document.id, now_ms())
            .await
            .map_err(|error| error.to_string())?;
        if let Some(conflict) = materialized.conflict {
            return Err(conflict
                .error
                .unwrap_or_else(|| "plan.md materialization conflicted".into()));
        }
        Ok(meridian_core::agent::engine::PlanUpdateResult {
            generation: appended.document.working_generation,
            sha256: appended.revision.content_sha256,
            applied_diff: request.patch,
        })
    }

    async fn submit_plan(
        &self,
        request: meridian_core::agent::engine::SubmitPlanRequest,
        cancel: &tokio_util::sync::CancellationToken,
    ) -> Result<meridian_core::agent::engine::PlanReviewSubmitOutcome, String> {
        use meridian_core::agent::engine::PlanReviewSubmitOutcome;
        use meridian_core::db::entity::plan_review_session::PlanReviewProviderKind;
        use meridian_core::db::models::turn::TurnPhase;
        use meridian_core::db::sea::ops::plan_review as plan_ops;
        use meridian_core::state::{PendingPlanReview, PlanReviewResolution};

        let db = &self.services.db;
        let now = now_ms();
        let document = db
            .write(async |tx| plan_ops::create_or_resume_document(tx, &self.conversation_id, now).await)
            .await
            .map_err(|error| error.to_string())?;
        let report = self
            .services
            .plan_files
            .reconcile_document(db, &document.id, now)
            .await
            .map_err(|error| error.to_string())?;
        if report.conflict.is_some() {
            return Err("plan.md is in conflict and cannot be submitted".into());
        }
        let bundle = db
            .write(async |tx| {
                let document = plan_ops::get_document(tx, &document.id)
                    .await
                    .map_err(|error| error.to_string())?;
                let head = plan_ops::get_head_revision(tx, &document.id)
                    .await
                    .map_err(|error| error.to_string())?
                    .ok_or_else(|| "plan.md has no saved revision; create it with update_plan first".to_string())?;
                plan_ops::submit_head_for_review(
                    tx,
                    &plan_ops::PlanReviewSubmit {
                        document_id: &document.id,
                        expected_generation: document.working_generation,
                        expected_head_sha256: &head.content_sha256,
                        turn_id: Some(&request.turn_id),
                        assistant_message_id: Some(&request.assistant_message_id),
                        provider_call_id: Some(&request.provider_call_id),
                        provider_kind: PlanReviewProviderKind::Native,
                        now,
                    },
                )
                .await
            })
            .await
            .map_err(|error: plan_ops::PlanReviewStoreError| error.to_string())?;

        let review_id = bundle.review.id.clone();
        let event = meridian_core::events::PlanReviewEvent {
            review_id: review_id.clone(),
            conversation_id: self.conversation_id.clone(),
            document_id: bundle.document.id,
            revision_id: bundle.submitted_revision.id,
            turn_id: request.turn_id.clone(),
            status: bundle.review.state.as_str().to_string(),
            lock_version: bundle.review.lock_version,
        };

        // Register the live waiter before emitting the event so a fast user
        // click can never race ahead of the waiter.
        let (tx, rx) = tokio::sync::oneshot::channel();
        self.services.plan_reviews.insert(
            review_id.clone(),
            PendingPlanReview {
                review_id: review_id.clone(),
                conversation_id: self.conversation_id.clone(),
                turn_id: request.turn_id.clone(),
                sender: tx,
            },
        );
        if let Err(error) = self.services.events.emit_plan_review_requested(&event) {
            tracing::warn!(%error, %review_id, "could not publish plan-review request");
        }

        let resolution = engine::in_phase(
            db,
            &request.turn_id,
            TurnPhase::AwaitingApproval,
            Some(meridian_core::agent::modes::EXIT_PLAN_TOOL),
            async {
                tokio::select! {
                    res = rx => res.ok(),
                    _ = cancel.cancelled() => None,
                }
            },
        )
        .await;

        match resolution {
            Some(PlanReviewResolution::Approved {
                accept_edits,
                clear_context,
                plan_markdown,
                edited_by_user,
                feedback,
            }) => Ok(PlanReviewSubmitOutcome::Approved {
                accept_edits,
                clear_context,
                plan_markdown,
                edited_by_user,
                feedback,
            }),
            Some(PlanReviewResolution::ChangesRequested { feedback }) => {
                Ok(PlanReviewSubmitOutcome::ChangesRequested { feedback })
            }
            None => {
                self.services.plan_reviews.claim(&review_id);
                let orphaned = db
                    .write(async |tx| {
                        plan_ops::orphan_review(
                            tx,
                            &review_id,
                            "The turn was stopped before this plan was decided",
                            now_ms(),
                        )
                        .await
                    })
                    .await;
                if let Ok(Some((doc, rev))) = orphaned {
                    let updated = meridian_core::events::PlanReviewEvent {
                        review_id: rev.id,
                        conversation_id: doc.conversation_id,
                        document_id: rev.document_id,
                        revision_id: rev.submitted_revision_id,
                        turn_id: rev.turn_id.unwrap_or_default(),
                        status: rev.state.as_str().to_string(),
                        lock_version: rev.lock_version,
                    };
                    let _ = self.services.events.emit_plan_review_updated(&updated);
                }
                Ok(PlanReviewSubmitOutcome::Cancelled)
            }
        }
    }
}

/// Everything a turn owes back, whichever way it leaves.
///
/// A turn has around thirty exits: seven early returns before the loop, twenty
/// or so inside it, cancellation, and panics. `Drop` is the only one of those
/// that every path takes, so all three obligations hang off it — release the
/// conversation, retire the approvals nobody is waiting on any more, and tell
/// the front end the turn is over.
///
/// The lease is held in an `Option` so it can be dropped by hand, in order. A
/// struct field is destroyed only once `Drop::drop` has returned, so leaving it
/// to that order would send the stop event while the conversation still read as
/// occupied — and the front end treats a stop as permission to send again.
struct TurnGuard<'a> {
    services: &'a Services,
    conversation_id: &'a str,
    turn_id: String,
    origin: TurnOrigin,
    trigger: meridian_core::turn::TurnTrigger,
    /// What did the waking, for a turn nobody asked for: a background task's id.
    trigger_ref: Option<String>,
    /// The row being written. Absent until the first iteration creates one —
    /// the early returns before that still owe a terminal stop, they just have
    /// no message to attach it to, and the front end would otherwise sit on the
    /// `streaming` flag its optimistic send set.
    message_id: Option<String>,
    /// Cleared once the turn's own stop event has gone out.
    armed: bool,
    lease: Option<TurnLease>,
}

impl TurnGuard<'_> {
    /// Open this turn's durable record.
    ///
    /// A method on the guard rather than a free call, so it cannot be made
    /// before the guard exists. Recording first would leave a window — one
    /// `await` on a pooled connection — in which a dropped task released the
    /// conversation and told the front end nothing, which is the state this
    /// guard was written to make unreachable.
    ///
    /// `Err` means the id is already on record, and the caller must not go on
    /// to close that turn out.
    async fn open_record(&self, db: &meridian_core::db::sea::cap::Db) -> Result<(), String> {
        turn_record::begin_triggered(
            db,
            &self.turn_id,
            self.conversation_id,
            self.origin,
            None,
            self.trigger,
            self.trigger_ref.as_deref(),
        )
        .await
    }

    /// Hand the conversation back. Called just before the turn's own stop event
    /// goes out, so "the stream ended" and "you may send again" become true at
    /// the same moment. What still runs after it — generating a title — is a
    /// whole model call, and holding the conversation across that would refuse
    /// every follow-up message for as long as it took.
    ///
    /// The title write itself is safe to race: it touches `title` and nothing
    /// the transcript is read through.
    fn release(&mut self) {
        self.lease.take();
    }

    fn disarm(&mut self) {
        self.armed = false;
    }
}

impl Drop for TurnGuard<'_> {
    fn drop(&mut self) {
        // Nobody is left to answer these. Left behind, they would show the user
        // a card whose buttons reach a receiver that has already gone, and the
        // registry would grow one entry per abandoned turn.
        //
        // Through `approval::retire_turn` rather than a bare `retain`: a card
        // expiring as its turn dies is claimed by whichever of the two gets
        // there first, and the loser does nothing.
        meridian_core::approval::retire_turn(
            self.services,
            &self.turn_id,
            meridian_core::approval::RetireCause::TurnGone,
        );
        self.services.plan_reviews.cancel_turn(&self.turn_id);
        // Before the event, not after: a user who sends again the instant the
        // stream ends must not be told the conversation is busy.
        self.lease.take();
        if self.armed {
            let _ = self.services.events.emit_chat(ChatStreamEvent::Stop {
                reason: ChatStopReason::Error,
                message_id: self.message_id.clone(),
                turn_id: self.turn_id.clone(),
                conversation_id: self.conversation_id.to_string(),
                input_tokens: None,
                output_tokens: None,
            });
        }
    }
}

/// Ask the turn running for this conversation to stop.
///
/// `turn_id` names which run the caller meant to stop. Without it "stop, then
/// send again" could cancel the new turn instead of the old one: the two are
/// only told apart by id, and a stop takes effect asynchronously. `None` still
/// means "whatever is running here" — a reload loses the id, and the button has
/// to keep working.
///
/// Succeeds either way. A stop aimed at a turn that already ended is not a
/// failure the user needs to see; the front end clears its own state regardless.
#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ChatStopRequest {
    pub conversation_id: String,
    pub turn_id: RequiredNullable<String>,
}

#[tauri::command]
pub async fn stop_chat(app: tauri::AppHandle, request: ChatStopRequest) -> Result<(), String> {
    let ChatStopRequest {
        conversation_id,
        turn_id: RequiredNullable(turn_id),
    } = request;
    let services = app.services();
    let cancelled = services.turns.cancel(&conversation_id, turn_id.as_deref());
    if !cancelled {
        tracing::debug!(
            conversation_id = %conversation_id,
            turn_id = ?turn_id,
            "stop asked for a turn that is no longer running"
        );
    }
    Ok(())
}

#[cfg(test)]
mod command_contract_tests {
    use super::{ChatStartRequest, ChatStopRequest, compaction_can_split, select_turn_setting};
    use meridian_core::turn::TurnOrigin;
    use serde_json::json;

    /// Counted as `do_compact` counts: one question and answer can be split
    /// whatever frozen context sits between them, and a lone question cannot.
    #[test]
    fn compaction_counts_only_the_rows_it_can_split() {
        let row = |id: &str, role: &str| meridian_core::db::sea::ops::message::new_row(id, "c1", role, "x", 1);
        assert!(compaction_can_split(&[
            row("u", "user"),
            row("k", "context"),
            row("a", "assistant")
        ]));
        assert!(compaction_can_split(&[row("u", "user"), row("a", "assistant")]));
        assert!(!compaction_can_split(&[
            row("u", "user"),
            row("k", "context"),
            row("m", "context")
        ]));
    }

    fn chat_request() -> serde_json::Value {
        json!({
            "conversation_id": "conversation-1",
            "message": "hello",
            "turn_id": null,
            "replaces": null,
            "model_override": null,
            "provider_override": null,
            "thinking_level": null,
            "assistant_id": null,
            "fast": null,
            "mode": null,
            "voice": null,
            "context_refs": null,
            "conversation_refs": null
        })
    }

    #[test]
    fn chat_request_requires_every_nullable_key_and_rejects_unknown_fields() {
        serde_json::from_value::<ChatStartRequest>(chat_request()).unwrap();

        let mut missing = chat_request();
        missing.as_object_mut().unwrap().remove("mode");
        assert!(serde_json::from_value::<ChatStartRequest>(missing).is_err());

        let mut unknown = chat_request();
        unknown["future_field"] = json!(true);
        assert!(serde_json::from_value::<ChatStartRequest>(unknown).is_err());

        let mut invalid_mode = chat_request();
        invalid_mode["mode"] = json!("future_mode");
        assert!(serde_json::from_value::<ChatStartRequest>(invalid_mode).is_err());

        let mut incomplete_reference = chat_request();
        incomplete_reference["context_refs"] = json!([{
            "path": "src/main.rs",
            "line_start": null
        }]);
        assert!(serde_json::from_value::<ChatStartRequest>(incomplete_reference).is_err());
    }

    #[test]
    fn chat_stop_request_requires_explicit_nullable_turn_id() {
        serde_json::from_value::<ChatStopRequest>(json!({
            "conversation_id": "conversation-1",
            "turn_id": null
        }))
        .unwrap();
        assert!(
            serde_json::from_value::<ChatStopRequest>(json!({
                "conversation_id": "conversation-1"
            }))
            .is_err()
        );
    }

    #[test]
    fn plan_review_continuation_preserves_explicit_null_instead_of_reinheriting() {
        assert_eq!(
            select_turn_setting(TurnOrigin::PlanReview, None::<String>, Some("new-default".into())),
            None
        );
        assert_eq!(
            select_turn_setting(TurnOrigin::Desktop, None, Some("new-default".to_string())),
            Some("new-default".to_string())
        );
    }

    #[test]
    fn queued_turn_inherits_last_assistant_model_on_active_path() {
        let mut a1 = super::db::sea::ops::message::new_row("m1", "c1", "assistant", "first", 1);
        a1.provider_id = Some("p-openai".into());
        a1.model_id = Some("gpt-6.3-astra".into());
        let u2 = super::db::sea::ops::message::new_row("m2", "c1", "user", "queued follow-up", 2);
        let path = vec![a1, u2];
        assert_eq!(
            super::last_path_assistant_model(&path),
            Some(("p-openai".to_string(), "gpt-6.3-astra".to_string()))
        );
        // Empty provider_id or model_id is ignored rather than overriding with an incomplete pair.
        let mut incomplete = super::db::sea::ops::message::new_row("m3", "c1", "assistant", "partial", 3);
        incomplete.provider_id = Some("".into());
        incomplete.model_id = Some("gpt-6.3-astra".into());
        assert_eq!(super::last_path_assistant_model(&[incomplete]), None);
    }
}

/// The `(provider_id, model_id)` that actually answered last on a conversation's
/// active branch. Used by backend-initiated turns (queued follow-ups and
/// background-task wakeups) that carry no explicit composer override so they
/// continue on the conversation's active model instead of reverting to the
/// assistant's default.
fn last_path_assistant_model(path: &[db::entity::message::Model]) -> Option<(String, String)> {
    path.iter().rev().find_map(|m| {
        if m.role != "assistant" {
            return None;
        }
        match (m.provider_id.as_deref(), m.model_id.as_deref()) {
            (Some(pid), Some(mid)) if !pid.is_empty() && !mid.is_empty() => Some((pid.to_string(), mid.to_string())),
            _ => None,
        }
    })
}

/// The queue's way into an ordinary turn.
///
/// Registered once at startup, because `meridian_core` cannot reach a Tauri
/// command and this is the one thing it needs from up here. Holds `Services`
/// rather than an `AppHandle`: the handle is only ever used as a locator for
/// exactly this, and taking it would put the framework back below the line for
/// no gain.
pub struct DesktopTurns(pub Services);

#[async_trait::async_trait]
impl meridian_core::services::StartTurn for DesktopTurns {
    async fn start(
        &self,
        conversation_id: &str,
        queued: &meridian_core::db::entity::queued_prompt::Model,
    ) -> Result<(), String> {
        let queued_context = db::sea::ops::queued_prompt_context_item::list_prepared(&self.0.db, &queued.id)
            .await
            .map_err(|e| e.to_string())?;
        Box::pin(run_turn(
            self.0.clone(),
            conversation_id.to_string(),
            Some(queued.content.clone()),
            uuid::Uuid::new_v4().to_string(),
            None,
            // Every override left to the conversation's own configuration. A
            // queued message was typed without a model picker in front of it,
            // so inventing answers here would run it under settings nobody
            // chose — and the composer's are about the turn a person is
            // starting now, which this is not.
            None,
            None,
            None,
            None,
            None,
            None,
            None,
            None,
            // The queue froze both kinds of reference at enqueue time, so the
            // ids that produced them are not resupplied here.
            None,
            Some(queued_context),
            Some(queued.id.clone()),
            None,
            TurnOrigin::Desktop,
            false,
            false,
        ))
        .await
    }

    async fn start_unprompted(&self, conversation_id: &str) -> Result<(), String> {
        Box::pin(run_turn(
            self.0.clone(),
            conversation_id.to_string(),
            None,
            uuid::Uuid::new_v4().to_string(),
            None,
            // The conversation's own configuration, for the reason `start`
            // gives: nobody is choosing anything for this turn.
            None,
            None,
            None,
            None,
            None,
            None,
            None,
            None,
            None,
            None,
            None,
            None,
            TurnOrigin::Desktop,
            true,
            false,
        ))
        .await
    }
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ChatStartRequest {
    pub conversation_id: String,
    pub message: RequiredNullable<String>,
    pub turn_id: RequiredNullable<String>,
    pub replaces: RequiredNullable<String>,
    pub model_override: RequiredNullable<String>,
    pub provider_override: RequiredNullable<String>,
    pub thinking_level: RequiredNullable<meridian_core::provider::capabilities::StoredThinkingLevel>,
    pub assistant_id: RequiredNullable<String>,
    pub fast: RequiredNullable<bool>,
    pub mode: RequiredNullable<meridian_core::agent::modes::ChatMode>,
    pub voice: RequiredNullable<bool>,
    pub context_refs: RequiredNullable<Vec<meridian_core::workspace::reference::WorkspaceReferenceRequest>>,
    /// Conversations the user dragged into the composer, as bare ids. Not part
    /// of `context_refs`: a dragged thread has no `@` marker in the visible
    /// text, so the reconcile-against-the-message contract cannot apply — the
    /// backend validates these on their own terms instead.
    pub conversation_refs: RequiredNullable<Vec<String>>,
}

#[tauri::command]
// Everything this turn logs is tagged with the conversation, so "why did that
// one fail" is a single query rather than a scan. skip_all because the message
// body must never reach the log.
#[tracing::instrument(
    skip_all,
    fields(
        conversation_id = %request.conversation_id,
        model = tracing::field::Empty,
        provider_type = tracing::field::Empty,
        api_format = tracing::field::Empty
    )
)]
/// Run a turn.
///
/// `message` and `replaces` together pick which of three things this is:
///
/// | message | replaces | |
/// |---|---|---|
/// | set   | unset | continue the conversation from its head |
/// | unset | set   | regenerate: another answer alongside that one |
/// | set   | set   | edit: another version of that question, answered afresh |
///
/// `replaces` names the message being offered an alternative, not the parent of
/// the new one — the parent is looked up from it. That way editing the opening
/// message works like editing any other: it has no parent, and the new version
/// becomes a second root rather than being appended to the end.
///
/// The named message is never modified or removed; it stays reachable as a
/// sibling of what this turn writes.
///
/// `turn_id` is the front end's, minted before it sent. See
/// `TurnCoordinator::try_acquire_turn_as` for why it is not minted here.
pub async fn start_chat(app: tauri::AppHandle, request: ChatStartRequest) -> Result<(), String> {
    let ChatStartRequest {
        conversation_id,
        message: RequiredNullable(message),
        turn_id: RequiredNullable(turn_id),
        replaces: RequiredNullable(replaces),
        model_override: RequiredNullable(model_override),
        provider_override: RequiredNullable(provider_override),
        thinking_level: RequiredNullable(thinking_level),
        assistant_id: RequiredNullable(assistant_id),
        fast: RequiredNullable(fast),
        mode: RequiredNullable(mode),
        voice: RequiredNullable(voice),
        context_refs: RequiredNullable(context_refs),
        conversation_refs: RequiredNullable(conversation_refs),
    } = request;
    // Decided here rather than inside, so the failure path below can name the
    // turn it is closing without depending on how far the run got.
    //
    // Parsed rather than taken as given: this ends up as a primary key, and the
    // canonical form is what stops the same id in two spellings from opening
    // two records. A value that is not a uuid at all is a bug on the other side
    // and is refused outright.
    let turn_id = match turn_id {
        Some(raw) => uuid::Uuid::parse_str(&raw)
            .map_err(|_| "turn id must be a uuid".to_string())?
            .to_string(),
        None => uuid::Uuid::new_v4().to_string(),
    };
    // Box the turn future: Tauri wraps every async command in nested
    // `async move` state machines and moves it by value through
    // `generate_handler!` -> `tauri::async_runtime::spawn` -> `tokio::task::spawn`,
    // which multiplies the future size ~27x on the 1 MiB Windows main thread stack.
    Box::pin(run_turn(
        app.services(),
        conversation_id,
        message,
        turn_id,
        replaces,
        model_override,
        provider_override,
        thinking_level.map(|level| level.as_str().to_string()),
        assistant_id,
        fast,
        mode.map(|mode| mode.as_str().to_string()),
        voice,
        context_refs,
        conversation_refs,
        None,
        None,
        None,
        TurnOrigin::Desktop,
        false,
        false,
    ))
    .await
}

struct ClearContextFollowUp {
    prompt: String,
    model: String,
    provider_id: String,
    thinking_level: Option<String>,
    fast: bool,
    assistant_id: Option<String>,
    accept_edits: bool,
}

/// One desktop turn, from anything that has `Services`.
#[allow(clippy::too_many_arguments)]
pub async fn run_turn(
    services: Services,
    conversation_id: String,
    message: Option<String>,
    turn_id: String,
    replaces: Option<String>,
    model_override: Option<String>,
    provider_override: Option<String>,
    thinking_level: Option<String>,
    assistant_id: Option<String>,
    fast: Option<bool>,
    mode: Option<String>,
    voice: Option<bool>,
    context_refs: Option<Vec<meridian_core::workspace::reference::WorkspaceReferenceRequest>>,
    conversation_refs: Option<Vec<String>>,
    queued_context: Option<Vec<meridian_core::workspace::reference::PreparedContextItem>>,
    queued: Option<String>,
    accept_edits_override: Option<bool>,
    origin: TurnOrigin,
    wake: bool,
    clear_context: bool,
) -> Result<(), String> {
    Box::pin(run_turn_with_review_override(
        services,
        conversation_id,
        message,
        turn_id,
        replaces,
        model_override,
        provider_override,
        thinking_level,
        assistant_id,
        fast,
        mode,
        voice,
        context_refs,
        conversation_refs,
        queued_context,
        queued,
        accept_edits_override,
        origin,
        wake,
        clear_context,
        None,
    ))
    .await
}

/// Same as [`run_turn`], with optional per-turn Auto-Review overrides (used by
/// Android system default Voice Assist turns).
#[allow(clippy::too_many_arguments)]
pub async fn run_turn_with_review_override(
    services: Services,
    conversation_id: String,
    mut message: Option<String>,
    mut turn_id: String,
    mut replaces: Option<String>,
    mut model_override: Option<String>,
    mut provider_override: Option<String>,
    mut thinking_level: Option<String>,
    mut assistant_id: Option<String>,
    mut fast: Option<bool>,
    mut mode: Option<String>,
    mut voice: Option<bool>,
    mut context_refs: Option<Vec<meridian_core::workspace::reference::WorkspaceReferenceRequest>>,
    mut conversation_refs: Option<Vec<String>>,
    mut queued_context: Option<Vec<meridian_core::workspace::reference::PreparedContextItem>>,
    mut queued: Option<String>,
    mut accept_edits_override: Option<bool>,
    mut origin: TurnOrigin,
    mut wake: bool,
    mut clear_context: bool,
    auto_review_override: Option<crate::voice_assist::AutoReviewTurnOverride>,
) -> Result<(), String> {
    loop {
        let lease = services
            .turns
            .clone()
            .try_acquire_turn_as(&conversation_id, origin, turn_id.clone())
            .map_err(|busy| busy.to_string())?;

        let recorded = Arc::new(AtomicBool::new(false));

        let result = Box::pin(chat_inner(
            services.clone(),
            conversation_id.clone(),
            message.take(),
            lease,
            Arc::clone(&recorded),
            replaces.take(),
            model_override.take(),
            provider_override.take(),
            thinking_level.take(),
            assistant_id.take(),
            fast.take(),
            mode.take(),
            voice.take(),
            context_refs.take(),
            conversation_refs.take(),
            queued_context.take(),
            queued.take(),
            accept_edits_override.take(),
            origin,
            wake,
            clear_context,
            auto_review_override.clone(),
        ))
        .await
        .inspect_err(|e| tracing::error!(error = %e, "turn failed"));

        match result {
            Ok(Some(follow_up)) => {
                message = Some(follow_up.prompt);
                turn_id = uuid::Uuid::new_v4().to_string();
                model_override = Some(follow_up.model);
                provider_override = Some(follow_up.provider_id);
                thinking_level = follow_up.thinking_level;
                assistant_id = follow_up.assistant_id;
                fast = Some(follow_up.fast);
                mode = Some(meridian_core::agent::modes::WORK_MODE.to_string());
                accept_edits_override = Some(follow_up.accept_edits);
                origin = TurnOrigin::Desktop;
                wake = false;
                clear_context = true;
            }
            Ok(None) => {
                meridian_core::agent::queue::after_recorded_turn(&services, &conversation_id, &turn_id).await?;
                return Ok(());
            }
            Err(error) => {
                if recorded.load(Ordering::Relaxed) {
                    turn_record::finish(&services.db, &turn_id, TurnStatus::Failed, Some(&error)).await;
                }
                meridian_core::agent::queue::after_recorded_turn(&services, &conversation_id, &turn_id).await?;
                return Err(error);
            }
        }
    }
}

const CLEAR_CONTEXT_PLAN_MARKER: &str =
    "Context cleared after plan approval. Follow the approved plan in the next message.";

#[allow(clippy::too_many_arguments)]
async fn chat_inner(
    services: Services,
    conversation_id: String,
    message: Option<String>,
    lease: TurnLease,
    recorded: Arc<AtomicBool>,
    replaces: Option<String>,
    model_override: Option<String>,
    provider_override: Option<String>,
    thinking_level: Option<String>,
    assistant_id: Option<String>,
    fast: Option<bool>,
    mode: Option<String>,
    voice: Option<bool>,
    context_refs: Option<Vec<meridian_core::workspace::reference::WorkspaceReferenceRequest>>,
    conversation_refs: Option<Vec<String>>,
    queued_context: Option<Vec<meridian_core::workspace::reference::PreparedContextItem>>,
    queued: Option<String>,
    accept_edits_override: Option<bool>,
    origin: TurnOrigin,
    wake: bool,
    clear_context: bool,
    auto_review_override: Option<crate::voice_assist::AutoReviewTurnOverride>,
) -> Result<Option<ClearContextFollowUp>, String> {
    let secrets = &services.secrets;
    // Every stream event this turn sends goes through here. The bus is an `Arc`
    // inside, so the clone is a refcount bump.
    let emitter = meridian_core::events::BusEmit(services.events.clone());

    // Names this run of the turn, as opposed to the conversation it belongs to
    // or the assistant row it is currently writing (which changes every
    // iteration).
    let turn_id = lease.turn_id().to_string();
    let cancel = lease.cancel_token().clone();
    // From here on every exit goes through this: the lease, the approvals and
    // the terminal stop event are all released by its `Drop`.
    // An approved plan carrying on is the one turn here with no question of
    // its own: nothing typed, nothing replaced, started by the review.
    let trigger = if wake {
        meridian_core::turn::TurnTrigger::TaskCompletion
    } else if origin == TurnOrigin::PlanReview && message.is_none() && replaces.is_none() {
        meridian_core::turn::TurnTrigger::PlanContinuation
    } else {
        meridian_core::turn::TurnTrigger::User
    };
    let mut stop_guard = TurnGuard {
        services: &services,
        conversation_id: &conversation_id,
        turn_id: turn_id.clone(),
        origin,
        trigger,
        trigger_ref: None,
        message_id: None,
        armed: true,
        lease: Some(lease),
    };

    // Which task a wake is answering, so the record can name it. Read here,
    // with the guard up, because nothing may be awaited between taking the
    // lease and handing it to the guard. Only a label: the claim below decides
    // which notices this turn actually pays.
    #[cfg(not(target_os = "android"))]
    if wake {
        stop_guard.trigger_ref = meridian_core::background::first_wake(&services.db, &conversation_id).await;
    }

    // Only now, with the guard up. From here the row says `running`; every exit
    // that reaches an ending overwrites that, and every exit that does not — a
    // kill, a power cut — leaves it as the record that this turn never
    // finished. Deliberately never written from the guard's `Drop`: destructors
    // do not run for the case this is all for.
    //
    // Refused, not logged, if the id is already on record: these are minted by
    // the front end, and a replayed one would rewrite the finished turn it
    // names and file this turn's messages under it.
    stop_guard.open_record(&services.db).await?;
    recorded.store(true, Ordering::Relaxed);

    // Whatever background tasks ended since the model last heard, told before
    // it answers anything — and before the history is read, so the notices are
    // in it. Not for a regeneration, which answers from a point before the
    // head that the notices would hang off, nor for a plan continuation, which
    // resumes from its own tool result.
    //
    // A wake with nothing left to tell is over before it starts: a turn that
    // was running took the notices at a round boundary between the pump
    // looking and this turn getting the conversation.
    #[cfg(not(target_os = "android"))]
    if origin == TurnOrigin::Desktop && replaces.is_none() {
        let told = meridian_core::background::claim(&services.db, &conversation_id, &turn_id).await?;
        if wake && told.is_empty() {
            turn_record::finish(&services.db, &turn_id, TurnStatus::Done, None).await;
            stop_guard.disarm();
            return Ok(None);
        }
    }

    // Continuing from the head, after a request that failed: the empty row it
    // opened was never sent, and replaying it would put an empty answer in the
    // history every time somebody retries. Under the lease, so no turn is
    // writing past it.
    if replaces.is_none() {
        let retracted = services
            .db
            .write(async |tx| db::sea::ops::message::retract_failed_head(tx, &conversation_id).await)
            .await
            .map_err(|e| e.to_string())?;
        if let Some(id) = retracted {
            tracing::debug!(message_id = %id, "took back the empty row of a failed request");
        }
        #[cfg(not(target_os = "android"))]
        meridian_core::board_collab::flush_pending_attach_context(&services.db, &conversation_id, now_ms()).await?;
    }

    // Load conversation + assistant + active path + project path
    let (assistant, pinned_pair, ctx, conv_title, project_path, project_id, conv_prefs, branch_parent) = services
        .db
        .read(async |tx| {
            let Some(conv) = db::sea::ops::conversation::get(tx, &conversation_id).await? else {
                return Ok(Err(format!("conversation {conversation_id} not found")));
            };
            let effective_aid = select_turn_setting(origin, assistant_id.as_deref(), conv.assistant_id.as_deref());
            // Pinned before anything derives from it. A delegated run stays
            // writable after it ends, and a follow-up has to go to the model the
            // transcript was written by — one conversation spanning two models
            // with no record of where it changed is not something anyone can
            // read afterwards. An explicit override from the model picker still
            // wins; this is the fallback, not a lock. An assistant or project
            // that cannot be read is none, as before.
            let assistant = match effective_aid {
                Some(aid) => db::sea::ops::assistant::get(tx, aid).await.ok().flatten(),
                None => None,
            };
            let pinned_pair = conv.pinned_model().map(|(p, m)| (p.to_owned(), m.to_owned()));
            let assistant = conv.pin_model(assistant);
            let history = db::sea::ops::message::list(tx, &conversation_id).await?;
            let project = match conv.project_id.as_deref() {
                Some(pid) => db::sea::ops::project::get(tx, pid).await.ok().flatten(),
                None => None,
            };
            if project.as_ref().is_some_and(|p| {
                matches!(
                    p.source_type,
                    db::entity::project::ProjectSource::ChannelDirect
                        | db::entity::project::ProjectSource::ChannelGroup
                )
            }) {
                return Ok(Err("archived channel conversations are read-only".to_string()));
            }
            // Where the turn works: the resolver's answer, not the project's
            // path read here — a board card works in its worktree, and one
            // whose worktree was removed has nowhere to work and is refused.
            // Every use below (instructions, sandbox root, references, journal,
            // the tools' directory, plan transitions) takes this one value.
            let project_path = match meridian_core::workspace::configured_dir_in(tx, &conversation_id).await {
                Ok((dir, _)) => dir.map(|dir| dir.to_string_lossy().into_owned()),
                Err(e) => return Ok(Err(e)),
            };
            let project_id = project.as_ref().map(|p| p.id.clone());
            // Conversation-level reasoning prefs act as the fallback when the
            // request doesn't carry an explicit override.
            let conv_prefs = (
                conv.thinking_level.clone(),
                conv.fast_mode.get(),
                conv.mode.clone(),
                conv.accept_edits.get(),
            );
            // Where the new messages hang. Looked up from the message being
            // replaced rather than passed in, so replacing a root works without
            // a special case: its parent is None, and the new version becomes a
            // second root.
            let replaced = replaces.as_deref().and_then(|id| history.iter().find(|m| m.id == id));
            if replaces.is_some() && replaced.is_none() {
                return Ok(Err("the message being replaced is not in this conversation".to_string()));
            }
            let branch_parent = replaced.and_then(|m| m.parent_id.clone());

            // Resolved once and threaded through the turn. Re-reading the head
            // per row would let a concurrent turn's writes splice into this one.
            //
            // Branching reads up to the fork point rather than the conversation
            // head, so the model sees the history as it stood when the message
            // being replaced was written — not whatever came after it.
            //
            // Replacing a root means there is no history at all; the usual
            // "no head, use the newest row" fallback would wrongly hand back the
            // whole conversation, so that case is built empty.
            let ctx = match (replaced.is_some(), branch_parent.as_deref()) {
                (true, None) => db::sea::ops::message::ActiveContext {
                    path: Vec::new(),
                    summary: None,
                    anchor_index: None,
                    head_id: None,
                },
                (true, parent) => db::sea::ops::message::active_context(&history, parent),
                (false, _) => db::sea::ops::message::active_context(&history, conv.head_message_id.as_deref()),
            };
            Ok::<_, db::sea::DbErr>(Ok((
                assistant,
                pinned_pair,
                ctx,
                conv.title,
                project_path,
                project_id,
                conv_prefs,
                branch_parent,
            )))
        })
        .await
        .map_err(|e| e.to_string())??;
    let mut stored_context_items = load_message_context_items(&services.db, &ctx).await?;

    // Cancel any pending idle warm / expiry compaction timer before this turn
    // touches the conversation, keeping the warm prefix snapshot in case
    // pre-turn auto-compaction fires right below.
    let pre_turn_warm_prefix = services.cache_lifecycle.take_warm_prefix(&conversation_id);

    // Resolve provider config (with optional overrides).
    //
    // Priority:
    // 1. Explicit per-turn `(provider_override, model_override)` from the caller.
    // 2. Conversation's `pinned_pair` when there is no assistant row (e.g. a
    //    native Kanban reviewer in a DB with no default assistant).
    // 3. When a queued follow-up (`DesktopTurns::start`) or background wakeup
    //    (`DesktopTurns::start_unprompted`) starts a turn with no explicit
    //    model/provider/assistant overrides on an unpinned conversation, inherit
    //    the `(provider_id, model_id)` that actually answered last on `ctx.path`
    //    so follow-up turns stay on the active model and keep its prompt cache
    //    instead of silently reverting to the assistant's default model.
    // 4. The bound assistant's default provider/model.
    let inherited_pair =
        if provider_override.is_none() && model_override.is_none() && assistant_id.is_none() && pinned_pair.is_none() {
            last_path_assistant_model(&ctx.path)
        } else {
            None
        };
    let resolved = match inherited_pair {
        Some((pid, mid)) => match meridian_core::agent::resolve_with_overrides(
            secrets,
            &services.db,
            assistant.as_ref(),
            Some(mid),
            Some(&pid),
        )
        .await
        {
            Ok(resolved) => resolved,
            Err(_) => {
                meridian_core::agent::resolve_with_overrides(secrets, &services.db, assistant.as_ref(), None, None)
                    .await?
            }
        },
        None => {
            let (effective_provider_override, effective_model_override) = match (
                provider_override.as_deref(),
                model_override.as_deref(),
                assistant.as_ref(),
                pinned_pair.as_ref(),
            ) {
                (None, None, None, Some((p, m))) => (Some(p.as_str()), Some(m.clone())),
                _ => (provider_override.as_deref(), model_override.clone()),
            };
            meridian_core::agent::resolve_with_overrides(
                secrets,
                &services.db,
                assistant.as_ref(),
                effective_model_override,
                effective_provider_override,
            )
            .await?
        }
    };
    // Filled in now rather than declared at entry: which model a turn actually
    // used is the first thing a provider error needs explaining.
    tracing::Span::current().record("model", resolved.model.as_str());
    tracing::Span::current().record("provider_type", resolved.provider_type.as_str());
    tracing::Span::current().record("api_format", resolved.api_format.as_str());

    // Before the field is taken out of `resolved`: the wire borrows the whole
    // row, so moving anything out of it first makes this a borrow of a
    // partially moved value.
    // Kept as an `Arc` rather than a `Box`: the cache warmer replays through
    // the same adapter after this turn's own request has gone out, which
    // outlives the borrow the turn loop takes.
    let provider: Arc<dyn provider::ChatProvider> = Arc::from(provider::registry::create_provider(resolved.wire())?);
    let model = resolved.model.clone();

    // Needed before the tool set is assembled, unlike the other two prefs which
    // only matter once the request parameters are built.
    let conv_mode = conv_prefs.2.clone();

    let file_access = build_file_access(&services.db).await?;
    // How the previous turns stopped, for any that did not stop cleanly. Read
    // here rather than at the top because it is background about the
    // conversation, like the memory block, and travels the same way.
    //
    // Held in an Option that is emptied by the first reply this turn reads to
    // the end: reading the record settles nothing, and neither does sending a
    // request, since this turn may die on the way out or be refused over SSE
    // by a provider that already answered 200.
    let interrupted =
        meridian_core::agent::interrupted::load_block(&services.db, &services.turns, &conversation_id, &turn_id)
            .await?;
    // Everything the assistant may do this turn, and everything it is told.
    // Shared with the OneBot loop and the token estimator so the three cannot
    // drift apart again. The memory block is deliberately not part of it: that
    // one travels as a user-role message, because it is partly learned from
    // what other people said and the system prompt is for our own rules.
    let tool_registry = &services.tools;
    // Off the published snapshot. Reading it never waits on a server that is
    // mid-call — which is exactly what used to stop every other conversation
    // from starting a turn.
    let mode = meridian_core::agent::modes::resolve(mode.as_deref().or(conv_mode.as_deref()))?;
    // Kept so the turn can be re-resolved in place if the user approves a plan
    // mid-flight; everything else the resolver needs is still in scope. Sent
    // exactly as written: there are no template variables any more, and a
    // clock in the system prompt was the thing they were mostly used for —
    // which cost the prompt cache on every turn. The time travels on the
    // messages now (`<sent_at>`).
    let persona = assistant.as_ref().map(|a| a.system_prompt.clone()).unwrap_or_default();
    // Taken from the resolution rather than recomputed from the override and the
    // assistant. Those two miss the third case: with neither set, the resolver
    // falls back to the first enabled provider and really does send the request
    // there, which the old expression reported as `None`. That turn then priced
    // itself against no `model_configs` row and wrote a reply belonging to no
    // upstream.
    let effective_provider_id = Some(resolved.provider_id.clone());

    // Precedence: per-request override > conversation preference > assistant default.
    // Read once at the top of the turn: a mid-turn flip should not retroactively
    // widen calls the user is already looking at an approval card for.
    let accept_edits = accept_edits_override.unwrap_or(conv_prefs.3);
    let (conv_thinking_level, conv_fast_mode, _, _) = conv_prefs;
    let effective_level = select_turn_setting(origin, thinking_level, conv_thinking_level);
    let effective_stored_level = effective_level
        .as_deref()
        .map(meridian_core::provider::capabilities::StoredThinkingLevel::parse)
        .transpose()?;
    let effective_fast = fast.unwrap_or(conv_fast_mode);
    // Ahead of the tool set, and ahead of the compaction check: the summariser
    // and the turn it summarises have to send parameters filtered against the
    // same model, and what the model can be sent at all — whether it takes a
    // tools field — decides the tool set below.
    let mut turn_params = meridian_core::agent::resolve_turn_params(
        &services.db,
        meridian_core::agent::TurnParamsResolveRequest {
            assistant: assistant.as_ref(),
            provider_id: effective_provider_id.as_deref(),
            provider_type: &resolved.provider_type,
            api_format: &resolved.api_format,

            transport_profile: &resolved.transport_profile,
            codex_request_shape: resolved.codex_request_shape,
            codex_request_kind: meridian_core::provider::codex_metadata::CodexRequestKind::Turn,
            codex_thread_source: meridian_core::provider::codex_metadata::CodexThreadSource::User,
            model: &model,
            thinking_level: effective_level.as_deref(),
            fast: effective_fast,
        },
    )
    .await?;
    // What the provider caches is a prefix, and the conversation is what keeps
    // one stable across turns. Set here rather than inside the resolver, which
    // is also what the summariser and the token estimator go through: neither
    // sends the transcript's prefix, so pinning them to it buys nothing.
    turn_params.params.cache_key = Some(conversation_id.clone());
    turn_params.params.allow_server_store = true;
    // The three things only this layer knows, for a row that asked for the
    // Codex shape. `take`n and put back rather than mutated in place because
    // `in_turn` consumes; `None` here is the ordinary row and stays `None`.
    if let Some(metadata) = turn_params.params.codex_turn.take() {
        turn_params.params.codex_turn = Some(metadata.in_turn(&turn_id, now_ms(), project_id.is_some()));
    }
    // A model that cannot take tools is sent none at all — several providers
    // refuse any request carrying a tools field. Decided here rather than by
    // emptying the list afterwards, because `offered` is what authorises a call
    // and it is derived from the same resolution: the two have to go empty
    // together, and only the resolver can do that.
    //
    // A capability copy rather than a borrow: `turn_params.params` is moved
    // later in the turn.
    let supports_tools = turn_params.caps.supports_tools;
    let user_media = meridian_core::provider::registry::WireMediaPolicy::from_resolved(
        &resolved.provider_type,
        &resolved.api_format,
        &turn_params.caps,
    )?;
    // Copied for the same reason as the two above: `turn_params.params` is moved
    // later in the turn, and a mid-turn mode switch rebuilds the tool set — so
    // the list that suppresses the local `web_search` has to survive that.
    let turn_server_tools = turn_params.params.server_tools.clone();
    let cache_ttl_duration = turn_params.cache_ttl_duration;
    let resolved_compact_threshold = turn_params.compact_threshold;
    if !supports_tools {
        tracing::info!(model = %model, "the model cannot take tools; none are offered this turn");
    }

    // Sized against the window this turn actually goes into, as resolved just
    // above: the assistant's override when it has one, the model's otherwise.
    // These used to read the assistant's field directly with
    // `unwrap_or(128000)`, which sized a turn with no assistant for a window
    // nobody configured, and a turn whose assistant leaves the override at 0
    // (meaning "the model's") for a window of nothing — no project
    // instructions and the smallest memory slice. The estimator in
    // conversation.rs sizes the instructions from the same resolution.
    let window = turn_params.context_limit;
    let memory_request =
        meridian_core::agent::MemoryRequest::desktop(project_id.clone(), meridian_core::agent::memory_budget(window));
    let instruction_block = {
        let budget = instruction_budget(window);
        if budget > 0 {
            load_project_instructions(project_path.as_deref(), budget).await
        } else {
            None
        }
    };
    let context_blocks = vec![
        instruction_block.unwrap_or_default(),
        file_access_prompt(&file_access),
        // Mirrored in conversation.rs's estimator via the same function; the
        // OR with this turn's flag only matters before the message lands.
        meridian_core::voice::prompt::voice_context_block(&ctx.path, voice == Some(true)).unwrap_or_default(),
    ];

    // Where this turn's commands run. A read that fails is its own answer and
    // never "unset": unset is `auto`, and guessing `auto` for somebody who
    // chose a container runs their commands on the host. With the settings
    // unread no command runs until the user says, on a card, that it may run
    // outside the sandbox — see `meridian_core::sandbox::CommandSettings`.
    //
    // Read here, ahead of the turn config, because the base prompt tells the
    // model which shell its commands run under — from the same decision
    // `run_command` executes (`CommandShell::select`).
    //
    // **The error is returned rather than swallowed into `None`.** A
    // conversation set to run commands in a container and handed no policy
    // would run them on the host, silently — which is the failure the setting
    // exists to prevent, and the user would never learn of it. Failing the turn
    // costs them a message and tells them what is wrong.
    //
    // Not on Android, where `run_command` and the sandbox module are compiled
    // out: there is no command for either setting to govern, so nothing is read.
    #[cfg(not(target_os = "android"))]
    let command_settings = meridian_core::sandbox::CommandSettings::load(&services.db).await?;
    #[cfg(not(target_os = "android"))]
    let sandbox_policy = meridian_core::sandbox::resolve_command_sandbox(
        &command_settings,
        project_path.as_deref(),
        &conversation_id,
        Some(services.containers.clone()),
    )
    .map_err(|e| e.to_string())?;
    #[cfg(not(target_os = "android"))]
    let command_shell = Some(meridian_core::tools::command_shell::CommandShell::select(
        command_settings.shell(),
        sandbox_policy.is_container(),
    ));
    #[cfg(target_os = "android")]
    let command_shell = None;

    // Read once and carried, not re-read per use. It goes into the tool
    // description as a roster of models, and a mid-turn mode switch that
    // resolved a different one would quietly change what the model may delegate
    // to — halfway through a turn, with nothing on screen to say so.
    let (turn, sub_agent_catalog, parent_character) = {
        let registry = tool_registry.clone();
        let assistant2 = assistant.clone();
        let (conv_id, pid) = (conversation_id.clone(), project_id.clone());
        let (persona2, blocks) = (persona.clone(), context_blocks.clone());
        let server_tools = turn_server_tools.clone();
        let plugin_mixins = services.snapshot_plugin_mixins();
        let mcp_registry = services.mcp.clone();
        services
            .db
            .read(async |tx| {
                let catalog = match meridian_core::agent::sub_agents::catalog(tx).await {
                    Ok(catalog) => catalog,
                    Err(error) => return Ok::<_, db::sea::DbErr>(Err(error)),
                };
                let global_policy = match meridian_core::mcp::policy::read_global_default(tx).await {
                    Ok(policy) => policy,
                    Err(error) => return Ok(Err(error)),
                };
                let mcp_servers = db::sea::ops::mcp_server::list(tx).await?;
                let mcp_tools = mcp_registry.declared_tools(
                    &mcp_servers,
                    global_policy,
                    meridian_core::agent::hooks::ToolScope::LocalOnly,
                );
                let character = crate::character::DesktopCharacter::assemble(crate::character::DesktopCharacterSpec {
                    persona: persona2,
                    context_blocks: blocks,
                    mode: meridian_core::agent::modes::Modes::Switchable(mode),
                    supports_tools,
                    server_tools,
                    sub_agents: Some(catalog.clone()),
                    mcp_tools,
                    command_shell,
                    plugin_mixins,
                });
                let input = meridian_core::agent::turn_config::TurnConfigResolveRequest {
                    assistant: assistant2,
                    conversation_id: conv_id,
                    project_id: pid,
                    character: character.clone(),
                };
                Ok(meridian_core::agent::turn_config::resolve(tx, &registry, input)
                    .await
                    .map(|turn| (turn, catalog, character)))
            })
            .await
            .map_err(|e| e.to_string())??
    };
    let tool_defs = turn.tool_defs;
    let offered = turn.offered;
    let deferred_tools = turn.deferred_tools;
    let approval_policies = turn.approval_policies;
    let review_policy_addenda = turn.review_policy_addenda;
    // Sent as frozen context rows by the loop itself, ahead of the first
    // request, when they differ from what the conversation already holds.
    let catalogs = turn.catalogs;
    let request_approve_tools: std::collections::HashSet<String> = approval_policies
        .iter()
        .filter(|(_, policy)| **policy == meridian_core::agent::hooks::ToolApprovalPolicy::RequestApprove)
        .map(|(name, _)| name.clone())
        .collect();
    let system_prompt = turn.system_prompt;
    let keep_recent = assistant
        .as_ref()
        .map(|a| a.compact_keep_recent_tokens.max(0) as usize)
        // domain-default: migration m0007 gives the column this default; a row without one is absent configuration, not an unknown limit.
        .unwrap_or(20_000);
    let auto_compact = assistant
        .as_ref()
        .map(|a| a.auto_compact_enabled.get())
        .unwrap_or(false);

    let context_limit = turn_params.context_limit;
    let max_output = turn_params.max_output;
    let model_config = turn_params.model_config;
    let mut budget = TokenBudget::new_with_caps(
        &resolved.provider_type,
        &model,
        &turn_params.caps,
        context_limit,
        max_output,
        turn_params.compact_threshold,
    );
    budget.set_tools_tokens(&tool_defs);

    // The backend resolves the token again to validate the structured copy.
    // This ensures a stale or forged DTO cannot attach a path the message did
    // not name. A required explicit null means no selected references; it does
    // not activate a parser fallback.
    let prepared_context = match queued_context {
        Some(frozen) => frozen,
        None => {
            let parsed_refs = message
                .as_deref()
                .map(meridian_core::workspace::reference::parse_message_references)
                .unwrap_or_default();
            let effective_refs = meridian_core::workspace::reference::reconcile_references(
                context_refs.unwrap_or_default(),
                parsed_refs,
            )?;
            if message.is_none() && !effective_refs.is_empty() {
                return Err("regeneration cannot introduce new workspace references".into());
            }
            let mut items = if effective_refs.is_empty() {
                Vec::new()
            } else {
                let reference_context =
                    reference_tool_context(project_path.clone(), file_access.clone(), cancel.clone());
                meridian_core::workspace::reference::prepare_references(
                    &reference_context,
                    &effective_refs,
                    &budget.counter,
                    Some(context_limit),
                )
                .await?
            };
            // Dragged-in conversations freeze through the same carrier, spending
            // what the workspace references left of the same per-turn budget.
            let conv_refs = conversation_refs.unwrap_or_default();
            if !conv_refs.is_empty() {
                // The symmetric twin of the workspace check above: a regenerate
                // has no new user message for a new reference to belong to.
                if message.is_none() {
                    return Err("regeneration cannot introduce new conversation references".into());
                }
                let spent: usize = items.iter().map(|item| item.token_count.max(0) as usize).sum();
                let budget_left = meridian_core::workspace::reference::turn_context_token_limit(Some(context_limit))
                    .saturating_sub(spent);
                let frozen = meridian_core::agent::conversation_excerpt::freeze_conversation_refs(
                    &services.db,
                    &conversation_id,
                    &conv_refs,
                    budget_left,
                )
                .await?;
                items.extend(frozen);
            } else if message.is_some()
                && let Some(replaced) = replaces.as_deref()
            {
                // An edit re-extracts `@` from the new text, but a dragged-in
                // conversation left no marker there to re-extract — without
                // this, editing a message would silently drop its references.
                // The frozen bytes are copied from the message being replaced,
                // so the replay stays word-for-word; a re-freeze would show the
                // thread as it is now, which is not what the edited question
                // was asked about.
                // pool-read-before-write: the replaced message's frozen items never
                // change once written; this turn's write only adds a sibling.
                let rows = db::sea::ops::message_context_item::list_for_message(&services.db, replaced)
                    .await
                    .map_err(|e| e.to_string())?;
                let copied = rows
                    .into_iter()
                    .filter(|row| row.kind == meridian_core::workspace::reference::MessageContextKind::Conversation)
                    .map(|row| meridian_core::workspace::reference::PreparedContextItem {
                        id: uuid::Uuid::new_v4().to_string(),
                        kind: meridian_core::workspace::reference::MessageContextKind::Conversation,
                        content: row.content,
                        display_path: row.display_path,
                        line_start: row.line_start,
                        line_end: row.line_end,
                        content_hash: row.content_hash,
                        byte_count: row.byte_count,
                        line_count: row.line_count,
                        token_count: row.token_count,
                        truncated: i32::from(row.truncated.get()),
                        metadata: row.metadata,
                    })
                    .collect::<Vec<_>>();
                items.extend(copied);
            }
            items
        }
    };

    let circuit_breaker = {
        let mut map = services.compact_breakers.lock().await;
        map.entry(conversation_id.clone())
            .or_insert_with(|| Arc::new(CompactCircuitBreaker::new()))
            .clone()
    };

    // The instant this message was sent: the user row's `created_at`, and the
    // `<sent_at>` the provider is shown. **The only instant in scope for the
    // message**, by design — the live `ChatMessage` and the row must carry the
    // same value, or next turn's replay of the row diverges from what the
    // provider cached at exactly this message. The row is written further down,
    // after compaction; everything it is written with reads `sent_at`.
    //
    // Built through the function the next turn replays it with, so the two
    // cannot drift. The stored row keeps the clean transcript; the `[voice]`
    // marker is applied to the payload only. Absent only when regenerating,
    // which re-answers a question that is already on record.
    let sent_at = now_ms();
    let live_user = message
        .as_deref()
        .map(|m| persisted_user_message(m, (voice == Some(true)).then_some("voice"), None, sent_at));

    // Auto-compact: if enabled and tokens exceed threshold, compact before sending
    let mut compacted = false;
    if !clear_context && auto_compact && circuit_breaker.can_compact() {
        // Only to size the window. The real decision is taken after compaction,
        // against the path compaction leaves behind — see below.
        let probe = meridian_core::agent::plan_injection_async(
            &services.db,
            memory_request.clone(),
            ctx.live().to_vec(),
            now_ms(),
        )
        .await?;
        let todo_probe = plan_todo_injection(&services.db, &conversation_id, ctx.live()).await?;
        let pre_msgs = build_messages_with_context_items(
            system_prompt.trim(),
            &ctx,
            trailing_with_user_context(
                probe.as_ref().and_then(|i| i.text.as_deref()),
                todo_probe.as_ref().map(|t| t.text.as_str()),
                interrupted.as_ref().map(|r| r.text()),
                live_user.clone(),
                None,
                &prepared_context,
            ),
            &Default::default(),
            &stored_context_items,
        )?;
        budget.update_estimate(&pre_msgs);
        // `keep_recent` is a token budget now, so the old "more than twice the
        // kept message count" guard no longer describes anything. Two rows is
        // the least `do_compact` can split: something to summarise and an
        // anchor to keep — counted the way it counts them, without the frozen
        // context rows (memory, checklist, catalogs, tool notices) it lifts
        // aside. Counting those, a lone question plus two context rows looked
        // splittable, and the attempt failed and tripped the breaker.
        if budget.needs_compact() && compaction_can_split(&ctx.path) {
            services
                .events
                .emit_compact_start(&CompactStartEvent {
                    conversation_id: conversation_id.clone(),
                    mid_turn: false,
                    trigger: CompactTrigger::Threshold,
                })
                .ok();
            // Compaction deletes the old summary before writing the new one and
            // the two are not one transaction, so dying in here is its own kind
            // of half-finished. The bracket also restores `Streaming` however it
            // goes — leaving this phase set would have a crash in the answer
            // that follows reported as a compaction that never finished, and
            // tell the model its history might be half-rewritten when it is not.
            let compaction = engine::in_phase(
                &services.db,
                &turn_id,
                TurnPhase::Compacting,
                None,
                Box::pin(do_compact_with_options(
                    &services.db,
                    secrets,
                    &conversation_id,
                    assistant.as_ref(),
                    keep_recent,
                    CompactOptions {
                        custom_instructions: None,
                        warm_prefix: pre_turn_warm_prefix,
                        cancel: Some(&cancel),
                    },
                )),
            )
            .await;
            match compaction {
                Ok(_anchor) => {
                    compacted = true;
                    circuit_breaker.record_success();
                    services
                        .events
                        .emit_compact_done(&CompactDoneEvent {
                            conversation_id: conversation_id.clone(),
                            mid_turn: false,
                            trigger: CompactTrigger::Threshold,
                            outcome: CompactOutcome::Completed,
                            tokens_reclaimed: None,
                            error: None,
                        })
                        .ok();
                }
                Err(e) => {
                    tracing::warn!("Auto-compact failed: {e}");
                    circuit_breaker.record_failure();
                    // Surfaced rather than swallowed: a silent failure looks
                    // exactly like compaction never having been attempted, while
                    // the context indicator sits pinned at its limit.
                    services
                        .events
                        .emit_compact_done(&CompactDoneEvent {
                            conversation_id: conversation_id.clone(),
                            mid_turn: false,
                            trigger: CompactTrigger::Threshold,
                            outcome: CompactOutcome::Failed,
                            tokens_reclaimed: None,
                            error: Some(e),
                        })
                        .ok();
                }
            }
        }
    }

    // Compaction wrote a summary row, so the context has to be read again for it
    // to take effect.
    let ctx = if compacted {
        // Not a fallback to the pre-compaction context. Compaction has already
        // written the summary and moved the head, so carrying on with the old
        // path would send the very history that just overflowed — and do it
        // while reporting the turn as compacted.
        services
            .db
            .read(async |tx| {
                let Some(conv) = db::sea::ops::conversation::get(tx, &conversation_id).await? else {
                    return Ok(Err(format!("conversation {conversation_id} not found")));
                };
                let history = db::sea::ops::message::list(tx, &conversation_id).await?;
                Ok::<_, db::sea::DbErr>(Ok(db::sea::ops::message::active_context(
                    &history,
                    conv.head_message_id.as_deref(),
                )))
            })
            .await
            .map_err(|e| e.to_string())
            .and_then(|read| read)
            .map_err(|e| format!("compaction finished but its result could not be read back: {e}"))?
    } else {
        ctx
    };
    if compacted {
        stored_context_items = load_message_context_items(&services.db, &ctx).await?;
    }

    // Clear-context plan implementation: exclude every message prior to the
    // new implementation prompt by placing a lightweight summary boundary right
    // in front of it. The live payload and subsequent replays match byte-for-byte.
    let prior_path_ids: Vec<String> = if clear_context {
        ctx.path.iter().map(|m| m.id.clone()).collect()
    } else {
        Vec::new()
    };
    let mut ctx = ctx;
    if clear_context {
        let mut marker = db::sea::ops::message::new_row(
            "clear-context-marker",
            &conversation_id,
            "user",
            CLEAR_CONTEXT_PLAN_MARKER,
            sent_at,
        );
        marker.is_compact_summary = db::types::SqlBool::TRUE;
        ctx.anchor_index = Some(ctx.path.len());
        ctx.summary = Some(marker);
    }

    // After compaction, never before it: compaction moves the summary anchor, and
    // with it what `live()` returns. A plan made against the old path would be
    // reasoning about rows the model can no longer see — and since a cut history
    // is exactly the signal that everything has to be re-sent, getting this
    // ordering wrong is silent rather than loud.
    let t0 = now_ms();
    let injection =
        meridian_core::agent::plan_injection_async(&services.db, memory_request, ctx.live().to_vec(), t0).await?;
    let injected = injection.as_ref().and_then(|i| i.text.clone());
    // The checklist, frozen the same way and for the same reason; it goes right
    // after the memory block, which is the order the two rows are written in.
    let todo = plan_todo_injection(&services.db, &conversation_id, ctx.live()).await?;

    let mut chat_messages = build_messages_with_context_items(
        system_prompt.trim(),
        &ctx,
        trailing_with_user_context(
            injected.as_deref(),
            todo.as_ref().map(|t| t.text.as_str()),
            interrupted.as_ref().map(|r| r.text()),
            live_user,
            None,
            &prepared_context,
        ),
        &Default::default(),
        &stored_context_items,
    )?;
    resolve_sticker_parts_in_messages(&mut chat_messages)?;
    let files_root = Some(meridian_core::files::files_dir(&services.paths.data_dir));
    resolve_file_uris_in_messages(
        &mut chat_messages,
        files_root.as_deref(),
        &conversation_id,
        user_media.clone(),
    )?;
    // History is not rewritten here any more. Compaction is the one place that
    // replaces it wholesale, and the trim below is its emergency floor: a
    // per-turn pass over the tail is what used to break the cached prefix at a
    // moving boundary on every request.
    trim_to_context_limit(&mut chat_messages, context_limit, keep_recent, &budget.counter);

    let params = turn_params.params;

    // Persist user message
    let user_msg_id = uuid::Uuid::new_v4().to_string();
    // Stamped with `sent_at`, taken above before the request was assembled: it
    // marks where the turn began and is the instant the live message already
    // carries. Every later row stamps its own now_ms(), so relative times differ
    // per message and the turn's elapsed time is derivable.
    let now = sent_at;

    // Walks down the branch as the turn writes: every row hangs off the one
    // before it, so the whole turn is a single chain and any node with more than
    // one child is a real fork.
    //
    // Branching starts at the replaced message's parent, so what this turn
    // writes becomes its sibling rather than a continuation past it.
    let mut parent_cursor: Option<String> = if replaces.is_some() {
        branch_parent
    } else {
        ctx.head_id.clone()
    };

    // Ahead of the message, because that is where it was sent and where the next
    // turn has to find it.
    if let Some(ref injection) = injection {
        parent_cursor = meridian_core::agent::persist_injection(
            &services.db,
            injection,
            &conversation_id,
            &turn_id,
            parent_cursor,
            now,
        )
        .await;
    }
    // After memory, before the message: the order `trailing` sent them in.
    if let Some(ref todo) = todo {
        parent_cursor =
            persist_todo_injection(&services.db, todo, &conversation_id, &turn_id, parent_cursor, now).await;
    }
    // After todo, before the user message: persist `<interrupted_turn>` as a
    // `role="context"` row so Anthropic Preserved Thinking signatures bound to
    // it remain valid once `confirm_delivered` retires the live report.
    if let Some(ref report) = interrupted {
        parent_cursor = meridian_core::agent::persist_interrupted_injection(
            &services.db,
            report,
            &conversation_id,
            &turn_id,
            parent_cursor,
            now,
        )
        .await;
    }

    // Absent only when regenerating, which re-answers a question that is already
    // on record.
    if let Some(ref text) = message {
        let delivered_from_queue = queued.is_some();
        let row = db::entity::message::Model {
            // Desktop chats have a single implicit speaker.
            source: (voice == Some(true)).then(|| "voice".to_string()),
            turn_id: Some(turn_id.clone()),
            ..db::sea::ops::message::new_row(&user_msg_id, &conversation_id, "user", text, now)
        };
        // One IMMEDIATE write, because a queued message and the row it becomes
        // must not come apart: killed in between, either the item is still
        // queued and no row exists — deliver it again, safely — or the row is
        // in the transcript and the item is spent.
        services
            .db
            .write(async |tx| {
                db::sea::ops::message::append(tx, row, parent_cursor.as_deref()).await?;
                if clear_context {
                    db::sea::ops::message::delete_summaries_anchored_in(tx, &conversation_id, &prior_path_ids).await?;
                    let summary_id = uuid::Uuid::new_v4().to_string();
                    let mut summary_row = db::sea::ops::message::new_row(
                        &summary_id,
                        &conversation_id,
                        "user",
                        CLEAR_CONTEXT_PLAN_MARKER,
                        now,
                    );
                    summary_row.sort_order = -1;
                    summary_row.is_compact_summary = db::types::SqlBool::TRUE;
                    summary_row.compact_anchor_id = Some(user_msg_id.clone());
                    db::sea::ops::message::insert(tx, summary_row).await?;
                }
                db::sea::ops::message_context_item::insert_prepared(tx, &user_msg_id, &prepared_context, now).await?;
                if let Some(queued) = &queued {
                    db::sea::ops::queue::spend(tx, &conversation_id, queued, &turn_id, &user_msg_id, now).await?;
                }
                Ok(())
            })
            .await
            .map_err(|e: db::sea::DbErr| e.to_string())?;
        if clear_context {
            let _ = services.events.emit_chat(ChatStreamEvent::UserMessage {
                content: text.clone(),
                message_id: user_msg_id.clone(),
                conversation_id: conversation_id.clone(),
            });
            let _ = services.events.emit_conversation_updated(&conversation_id);
        }
        if delivered_from_queue {
            meridian_core::agent::queue::announce_delivered(&services, &conversation_id);
        }
        parent_cursor = Some(user_msg_id.clone());
    }

    let sleep_enabled = {
        // pool-read-before-write: whether to keep the machine awake guards none
        // of the writes that follow it in this turn.
        let stored = db::sea::ops::preference::get(&services.db, "sleep_inhibitor.enabled")
            .await
            .map_err(|error| error.to_string())?;
        db::sea::ops::preference::parse_bool("sleep_inhibitor.enabled", stored.as_deref(), true)?
    };
    // The same preference key, with more values in it. A second key would be
    // one that could disagree with the first, and there is no reading of
    // "enabled = false, mode = container" that is not a bug.
    // Missing still means enabled: sandbox-by-default on Windows.
    // Keep the machine awake for the rest of the turn (RAII; missing pref = enabled).
    let _sleep_guard = sleep_enabled.then(|| services.sleep.begin_turn());
    let tool_secrets = meridian_core::agent::build_tool_secrets(secrets, &services.db).await;
    // The shadow file journal for this turn: what the file primitives append
    // their observed transitions to. Desktop-only wiring for now — SAF paths
    // have no canonical key, so Android runs without one and its writes
    // surface as `external` on the next desktop observation.
    #[cfg(not(target_os = "android"))]
    let journal = Some(meridian_core::journal::capture::JournalCtx::new(
        services.db.clone(),
        meridian_core::journal::journal_root(&services.paths.data_dir),
        conversation_id.clone(),
        turn_id.clone(),
        meridian_core::turn::TurnOrigin::Desktop.as_str().to_string(),
        Some(model.clone()),
        project_id.clone(),
        project_path.as_deref().map(std::path::PathBuf::from),
        services.journal_shared.clone(),
    ));
    #[cfg(target_os = "android")]
    let journal = None;
    let tool_context = tools::ToolContext {
        working_directory: project_path.clone(),
        #[cfg(not(target_os = "android"))]
        shell: command_settings.shell(),
        #[cfg(target_os = "android")]
        shell: tools::ShellType::default_for_platform(),
        file_access,
        // Cloned rather than moved: approving a plan mid-turn re-resolves the
        // turn config, which needs the project again.
        project_id: project_id.clone(),
        conversation_id: Some(conversation_id.clone()),
        turn_id: Some(turn_id.clone()),
        assistant_id: assistant.as_ref().map(|a| a.id.clone()),
        db: Some(services.db.clone()),
        #[cfg(not(target_os = "android"))]
        sandbox_policy,
        #[cfg(not(target_os = "android"))]
        background: Some(meridian_core::background::Launcher::new(services.clone())),
        tool_secrets,
        cancel: cancel.clone(),
        journal,
    };

    let transitions = PlanTransitions {
        services: services.clone(),
        registry: tool_registry.clone(),
        assistant: assistant.clone(),
        conversation_id: conversation_id.clone(),
        project_id: project_id.clone(),
        persona,
        context_blocks,
        supports_tools,
        sub_agents: sub_agent_catalog,
        server_tools: turn_server_tools.clone(),
        command_shell,
    };

    // Assembled here rather than per call: by the time a `run_agent` arrives,
    // the assistant row, the project, the parent capability profile and the tool
    // context are hundreds of lines behind.
    let sub_agents = meridian_core::agent::sub_agent_runner::CoreSubAgentRunner {
        services: services.clone(),
        secrets: secrets.clone(),
        registry: tool_registry.clone(),
        coordinator: services.turns.clone(),
        mcp: services.mcp.clone(),
        approvals_factory: Arc::new(super::sub_agent::DesktopApprovalsFactory {
            services: services.clone(),
        }),
        sandbox_factory: Arc::new(meridian_core::agent::sub_agent_runner::InheritToolContextSandboxFactory),
        parent_character,
        parent_conversation_id: conversation_id.clone(),
        parent_cancel: cancel.clone(),
        assistant: assistant.clone(),
        project_id: project_id.clone(),
        tool_context: tool_context.clone(),
        files_root: files_root.clone(),
        accept_edits,
        keep_recent,
        // The desktop turn has no speaker gate and no session-scoped channel
        // hooks; both are inherited by sub-agents on the OneBot runner (H1).
        authorizer: None,
        extra_turn_hooks: Vec::new(),
    };

    // The loop itself is shared with the OneBot runner now. What stays here is
    // everything the two do not agree on and everything that brackets a turn
    // rather than being part of one: the lease, the turn record, the terminal
    // event, and this conversation's own setup and epilogue.
    let mcp = services.mcp.clone();
    let asker = super::approval_adapter::DesktopApprovals {
        services: services.clone(),
        cancel: cancel.clone(),
        turn_id: turn_id.clone(),
        conversation_id: conversation_id.clone(),
        // The user started this turn themselves; its cards belong here.
        bubble: None,
    };
    // Inert unless the user turned automatic review on and named a model, or
    // this turn carries an explicit Voice Assist Auto-Review override.
    // `unattended` is false: there is an interactive surface (window or
    // Android Live Update / QuickInteractActivity), so an unreadable review
    // falls back to asking rather than silently refusing.
    let (force_review, review_model_fallback, force_ask_scopes, combined_addenda) = match auto_review_override {
        Some(ov) => {
            let mut addenda = review_policy_addenda;
            addenda.extend(ov.policy_addenda);
            (
                ov.force_review,
                Some(format!("{}:{}", resolved.provider_id, resolved.model)),
                ov.force_ask_user_on_deny_scopes,
                addenda,
            )
        }
        None => (false, None, Vec::new(), review_policy_addenda),
    };
    let approvals = meridian_core::agent::auto_review::AutoReviewed::wrap(
        &asker,
        meridian_core::agent::auto_review::Context {
            services: services.clone(),
            conversation_id: conversation_id.clone(),
            turn_id: turn_id.clone(),
            working_directory: tool_context.working_directory.clone(),
            // The turn's own boundary, so the escalating pass can read exactly
            // what the turn could and nothing more. On Android that is the SAF
            // whitelist rather than the whole disk.
            file_access: tool_context.file_access.clone(),
            // One person, and they own the machine.
            party: meridian_core::agent::auto_review::ReviewParty::Single,
            unattended: false,
            force_review,
            review_model_fallback,
            fail_closed: std::collections::HashSet::new(),
            request_approve: request_approve_tools,
            force_ask_user_on_deny_scopes: force_ask_scopes,
            policy_addenda: combined_addenda,
        },
    )
    .await?;
    // Outermost, so it sees the reviewer's own refusals as well as the ones the
    // user gave. Underneath it, the denials cheapest to repeat — the ones
    // nothing stopped to ask about — would be exactly the ones it missed.
    let approvals = meridian_core::agent::denied::DeniedMemory::wrap(&approvals);
    // Per turn, because a row it writes belongs to the turn it interrupted —
    // which is where the model reads it.
    // Wrapped, so that taking one off the queue mid-turn reaches the window.
    // The row and the item are spent in one transaction inside the port; what
    // the wrapper adds is the only thing that says so.
    let interjections = meridian_core::agent::queue::Announcing::wrap(
        services.events.clone(),
        meridian_core::agent::queue::Interjections::new(services.db.clone(), conversation_id.clone(), turn_id.clone()),
    );
    // And a background task that ends while this turn runs is told at the
    // next round, after whatever was typed in the same interval.
    #[cfg(not(target_os = "android"))]
    let notices =
        meridian_core::background::TaskNotices::new(services.db.clone(), conversation_id.clone(), turn_id.clone());
    #[cfg(not(target_os = "android"))]
    let steering = engine::Chain(vec![&interjections, &notices]);
    #[cfg(target_os = "android")]
    let steering = engine::Chain(vec![&interjections]);
    let pricing = model_config
        .as_ref()
        .map(meridian_core::agent::pricing::TurnPricing::of)
        .transpose()
        .map_err(|error| error.to_string())?
        .flatten();
    let base_prices = pricing.as_ref().map(|p| p.base().clone());
    let plugin_mixins = services.snapshot_plugin_mixins();
    let turn_hooks = services.snapshot_turn_hooks();
    let outcome = Box::pin(engine::run_turn(
        &engine::TurnServices {
            db: &services.db,
            tools: tool_registry,
            mcp: &mcp,
            redaction: &services.redaction,
            redaction_mappings: &services.redaction_mappings,
        },
        engine::TurnSetup {
            trigger,
            catalogs,
            provider: &*provider,
            // Cloned because the title request below reuses the model, and it
            // runs after the turn rather than inside it.
            params: params.clone(),
            chat_messages,
            tool_defs,
            offered,
            deferred_tools,
            approval_policies,
            mode,
            tool_context,
            budget,
            turn_id: turn_id.clone(),
            conversation_id: conversation_id.clone(),
            provider_id: Some(resolved.provider_id.clone()),
            provider_name: Some(resolved.provider_name.clone()),
            parent_cursor,
            cancel: cancel.clone(),
            keep_recent,
            context_limit,
            // Streaming lifecycle only: the timer dies with the turn.
            // `cache_ttl_duration` is `None` for an upstream whose entry
            // lifetime nobody documents, and an unknown lifetime is not a
            // licence to guess.
            warm: cache_ttl_duration.map(|ttl| meridian_core::agent::cache_warmer::WarmSeed {
                provider: Arc::clone(&provider),
                db: services.db.clone(),
                ttl,
                prices: base_prices.clone(),
                provider_id: Some(resolved.provider_id.clone()),
                provider_name: Some(resolved.provider_name.clone()),
                model_id: Some(resolved.model.clone()),
                conversation_id: conversation_id.clone(),
                turn_id: turn_id.clone(),
            }),
            // Where the call would land decides whether to ask, and a standing
            // yes to project edits can answer it. The other runner asks on the
            // declared permission alone -- see the drift list.
            approval_rule: engine::ApprovalRule::ByReach { accept_edits },
            withheld: engine::WithheldWording::Explained,
            files_root,
            user_media,
            interrupted,
            compaction: engine::CompactionPolicy::Attended {
                enabled: auto_compact,
                breaker: circuit_breaker.clone(),
            },
            // The turn prices itself as it goes. It has to: a model with tiered
            // rates cannot be billed from the totals this loop leaves behind,
            // because the totals are a sum over requests that were each priced
            // on their own size.
            pricing,
        },
        engine::TurnPorts {
            emit: Some(&emitter),
            approvals: &approvals,
            // The desktop streams every chunk to the window as it arrives and
            // runs no tools outside the registry, plugins, and MCP.
            interim: None,
            surface_tools: None,
            // Not an inbox: the desktop's is a table, so a message queued for
            // this turn survives the app being killed and is still there when
            // it comes back. Draining is what spends it.
            steering: Some(&steering),
            transitions: Some(&transitions),
            sub_agents: Some(&sub_agents),
            mixins: &plugin_mixins,
            authorizer: None,
            hooks: &turn_hooks,
        },
    ))
    .await;

    // Before the error is propagated, which is the whole reason `run_turn` hands
    // progress back rather than using `?`: the guard hangs this turn's terminal
    // event off the row it had reached, and a turn that died halfway still owes
    // the window one.
    stop_guard.message_id = outcome.progress.message_id.clone();
    let assistant_msg_id = outcome.progress.message_id.clone().unwrap_or_default();
    let total_input_tokens = outcome.progress.input_tokens;
    let total_output_tokens = outcome.progress.output_tokens;
    let turn_aborted = outcome.progress.aborted;
    let clear_context_plan = outcome.progress.clear_context_plan.clone();
    let last_round = outcome.progress.last_round.clone();
    let last_assistant_text = outcome.reply?;

    let (status, error) = if turn_aborted {
        (TurnStatus::Failed, Some(ERROR_LOOP_DETECTED))
    } else if cancel.is_cancelled() {
        (TurnStatus::Cancelled, None)
    } else {
        (TurnStatus::Done, None)
    };
    turn_record::finish(&services.db, &turn_id, status, error).await;

    let stop_reason = if turn_aborted {
        ChatStopReason::LoopDetected
    } else if cancel.is_cancelled() {
        ChatStopReason::Cancelled
    } else {
        ChatStopReason::EndTurn
    };
    // Released ahead of the event it announces, not after it.
    stop_guard.release();
    services.events.emit_chat(ChatStreamEvent::Stop {
        reason: stop_reason,
        message_id: Some(assistant_msg_id.clone()),
        turn_id: turn_id.clone(),
        conversation_id: conversation_id.clone(),
        input_tokens: total_input_tokens.value(),
        output_tokens: total_output_tokens.value(),
    })?;
    stop_guard.disarm();

    if stop_reason == ChatStopReason::EndTurn
        && clear_context_plan.is_none()
        && let Some(snapshot) = last_round
    {
        services.cache_lifecycle.record_warm_prefix(
            conversation_id.clone(),
            meridian_core::agent::cache_lifecycle::WarmPrefixRecord {
                provider: Arc::clone(&provider),
                provider_id: Some(resolved.provider_id.clone()),
                provider_name: Some(resolved.provider_name.clone()),
                model_id: model.clone(),
                keep_recent,
                context_limit,
                snapshot: snapshot.clone(),
            },
        );
        if let Some(ttl) = cache_ttl_duration {
            let seed = meridian_core::agent::cache_lifecycle::IdleCacheSeed::from_turn(
                assistant.as_ref(),
                resolved_compact_threshold,
                conversation_id.clone(),
                turn_id.clone(),
                Arc::clone(&provider),
                Some(resolved.provider_id.clone()),
                Some(resolved.provider_name.clone()),
                model.clone(),
                base_prices,
                ttl,
                keep_recent,
                context_limit,
                snapshot,
            );
            services.cache_lifecycle.arm(services.clone(), seed);
        }
    }

    let clear_context_follow_up = clear_context_plan.map(|clear_plan| ClearContextFollowUp {
        prompt: clear_plan.prompt,
        model: model.clone(),
        provider_id: resolved.provider_id.clone(),
        thinking_level: effective_stored_level.map(|level| level.as_str().to_string()),
        fast: effective_fast,
        assistant_id: assistant_id.clone(),
        accept_edits: clear_plan.accept_edits,
    });

    // Auto-generate title if first message
    if conv_title.is_none() {
        // Regenerating carries no new message, so the question comes back off the
        // path this turn answered.
        let titled_question = message
            .clone()
            .or_else(|| {
                ctx.path
                    .iter()
                    .rev()
                    .find(|m| m.role == "user")
                    .map(|m| m.content.clone())
            })
            .unwrap_or_default();
        let title_messages = vec![ChatMessage::user(&format!(
            "Generate a short title (max 6 words, no quotes, no punctuation) for this conversation:\nUser: {}\nAssistant: {}",
            titled_question,
            take_bytes_at_char_boundary(&last_assistant_text, 300)
        ))];
        // Who writes it: the auxiliary model when one is chosen
        // (`agent::auxiliary`), else the provider this turn already used.
        // Chosen and unusable skips the title rather than quietly naming the
        // conversation with the model the choice was made to avoid.
        let auxiliary = match meridian_core::agent::auxiliary::configured(
            secrets,
            &services.db,
            meridian_core::provider::codex_metadata::CodexRequestKind::Background,
        )
        .await
        .and_then(|found| {
            found
                .map(|auxiliary| {
                    provider::registry::create_provider(auxiliary.resolved.wire()).map(|built| (auxiliary, built))
                })
                .transpose()
        }) {
            Ok(found) => Some(found),
            Err(error) => {
                tracing::warn!(error = %error, "no title: the auxiliary model cannot be used");
                None
            }
        };
        let writer = auxiliary.as_ref().map(|found| match found {
            Some((auxiliary, built)) => TitleWriter {
                provider: built.as_ref(),
                max_tokens: auxiliary.turn.params.max_tokens,
                model: auxiliary.turn.params.model.clone(),
                provider_id: &auxiliary.resolved.provider_id,
                provider_name: &auxiliary.resolved.provider_name,
                ledger_model: &auxiliary.resolved.model,
            },
            None => TitleWriter {
                provider: provider.as_ref(),
                // Resolved with the turn (`agent::resolve_max_tokens`): an adapter that
                // requires an output ceiling is not handed a request without one.
                max_tokens: params.max_tokens,
                model: params.model.clone(),
                provider_id: &resolved.provider_id,
                provider_name: &resolved.provider_name,
                ledger_model: &model,
            },
        });
        // `chat_with_tools` with an empty list, for the usage `chat` throws
        // away. Naming a conversation is small and constant, but it happens on
        // every first exchange and used to appear on no bill at all.
        if let Some(writer) = writer
            && let Ok(answer) = writer
                .provider
                .chat_with_tools(
                    title_messages,
                    Vec::new(),
                    ChatParams {
                        max_tokens: writer.max_tokens,
                        model: writer.model.clone(),
                        temperature: Some(0.3),
                        ..Default::default()
                    },
                )
                .await
        {
            let title = answer.text.trim().trim_matches('"').trim_matches('\'').to_string();
            let title_usage = answer.usage;
            if !title.is_empty() {
                // The title and what it cost, in one write; the cost in a
                // savepoint, best effort as every side-request ledger write is.
                let written = services
                    .db
                    .write(async |tx| {
                        db::sea::ops::conversation::update_title(tx, &conversation_id, &title, now_ms()).await?;
                        // Filed against the reply the title was taken from —
                        // there is no row of its own, and this is the one it
                        // describes.
                        if let Some(usage) = title_usage {
                            let cost = db::sea::ops::audit::SideRequestCost {
                                role: db::sea::ops::audit::TITLE_ROLE,
                                message_id: &assistant_msg_id,
                                conversation_id: &conversation_id,
                                turn_id: None,
                                provider_id: Some(writer.provider_id),
                                provider_name: Some(writer.provider_name),
                                model_id: Some(writer.ledger_model),
                                usage: db::models::message::MessageUsage {
                                    input_tokens: usage.prompt_tokens,
                                    output_tokens: usage.completion_tokens,
                                    cache_read_tokens: usage.cache_read_tokens,
                                    cache_write_tokens: usage.cache_write_tokens,
                                    cache_write_1h_tokens: usage.cache_write_1h_tokens,
                                    server_tool_calls: usage.billable_tool_calls,
                                },
                                peak_prompt_tokens: usage.prompt_tokens,
                                summary: "title",
                            };
                            if let Err(e) = tx
                                .nested(async |tx| db::sea::ops::audit::record_side_request(tx, cost).await)
                                .await
                            {
                                tracing::warn!(error = %e, "could not record what the title cost");
                            }
                        }
                        Ok::<_, db::sea::DbErr>(())
                    })
                    .await;
                if let Err(e) = written {
                    tracing::warn!(error = %e, "could not save the generated title");
                }
                services.events.emit_conversation_updated(&conversation_id).ok();
            }
        }
    }

    Ok(clear_context_follow_up)
}
