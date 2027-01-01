//! The agent board's commands: cards, the columns they are in, and the
//! worktree each started card works in.
//!
//! A card's column is a person's choice, set here and nowhere else; starting a
//! card is the one write that also moves it (to running). Starting makes the
//! worktree first and the conversation second, and undoes the worktree when
//! the conversation cannot be made, so no conversation ever exists that should
//! work in a worktree and does not have one.
//!
//! A started card is deleted together with its conversation, and only once its
//! worktree is gone. Deleting the card alone would leave a conversation that is
//! no longer a card, which the working-directory resolver would then send to
//! the project's main checkout.

use serde::Serialize;

use crate::ServicesExt;
use crate::commands::entity_response::{
    BoardLockListResponse, BoardReviewConfigInfoResponse, BoardTaskInfoResponse, BoardTaskListResponse,
    BoardTaskReviewInfoResponse, BoardTaskReviewListResponse, ConversationInfoResponse,
};
use crate::commands::model_config::RequiredNullable;
use meridian_core::acp::{ProjectChoice, SessionOpening};
use meridian_core::board_collab::{ATTACH_CONTEXT_SOURCE, ReviewRequestInput, format_board_attached_message};
use meridian_core::db::entity::board_task::{BoardAgentKind, BoardSource, BoardStage};
use meridian_core::db::entity::board_task_review::{BoardReviewKind, BoardReviewStatus};
use meridian_core::db::entity::project::ProjectSource;
use meridian_core::db::sea::DbErr;
use meridian_core::db::sea::ops::{
    acp_session as acp_session_ops, assistant as assistant_ops, board_task, board_task_review as review_ops,
    conversation as conversation_ops, message as message_ops, project as project_ops, provider as provider_ops,
};
use meridian_core::services::Services;
use meridian_core::util::{double_option, now_ms};
use meridian_core::worktree;

/// The board's own channel: only these commands change a card, so only they
/// announce one. A payload of `None` asks for the whole board to be read again.
pub const BOARD_UPDATED_CHANNEL: &str = "board-updated";

#[derive(Debug, Clone, Serialize)]
pub struct BoardUpdatedEvent {
    pub task_id: Option<String>,
}

fn announce(services: &Services, task_id: Option<&str>) {
    let _ = services.events.emit_typed(
        BOARD_UPDATED_CHANNEL,
        &BoardUpdatedEvent {
            task_id: task_id.map(str::to_owned),
        },
    );
}

const TITLE_LIMIT: usize = 80;

fn title_of(title: &str) -> Result<String, String> {
    let title = title.trim();
    if title.is_empty() {
        return Err("a card needs a title".into());
    }
    Ok(title.chars().take(TITLE_LIMIT).collect())
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BoardTaskCreateRequest {
    project_id: String,
    title: String,
    request: RequiredNullable<String>,
    stage: BoardStage,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BoardTaskAttachRequest {
    conversation_id: String,
    project_id: RequiredNullable<String>,
    stage: BoardStage,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BoardTaskPositionRequest {
    stage: BoardStage,
    index: u32,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BoardTaskUpdateRequest {
    id: String,
    title: Option<String>,
    #[serde(default, deserialize_with = "double_option")]
    request: Option<Option<String>>,
    position: Option<BoardTaskPositionRequest>,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BoardTaskStartRequest {
    id: String,
    agent_kind: BoardAgentKind,
    acp_agent_id: RequiredNullable<String>,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BoardTaskWorktreeDeleteRequest {
    id: String,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BoardTaskDeleteRequest {
    id: String,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BoardTaskReviewStartRequest {
    task_id: String,
    kind: BoardReviewKind,
    summary: String,
    focus_points: RequiredNullable<String>,
    need_mutation_worktree: bool,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BoardTaskReviewCloseRequest {
    review_id: String,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BoardLockListRequest {
    project_id: RequiredNullable<String>,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BoardLockDeleteRequest {
    project_id: String,
    name: String,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BoardReviewConfigReadRequest {
    project_id: RequiredNullable<String>,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BoardReviewConfigUpdateRequest {
    project_id: RequiredNullable<String>,
    pair_agent_kind: RequiredNullable<BoardAgentKind>,
    pair_acp_agent_id: RequiredNullable<String>,
    pair_provider_id: RequiredNullable<String>,
    pair_model: RequiredNullable<String>,
    final_agent_kind: RequiredNullable<BoardAgentKind>,
    final_acp_agent_id: RequiredNullable<String>,
    final_provider_id: RequiredNullable<String>,
    final_model: RequiredNullable<String>,
    lark_notify_enabled: bool,
    lark_notify_receive_id: RequiredNullable<String>,
    lark_notify_after_secs: i32,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BoardReviewConfigDeleteRequest {
    project_id: String,
}

#[derive(Debug, Serialize)]
pub struct BoardTaskStartResponse {
    pub task: BoardTaskInfoResponse,
    pub conversation: ConversationInfoResponse,
}

async fn card(services: &Services, id: &str) -> Result<meridian_core::db::entity::board_task::Model, String> {
    board_task::get(&services.db, id)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("board card `{id}` not found"))
}

#[tauri::command]
pub async fn list_board_tasks(app: tauri::AppHandle) -> Result<BoardTaskListResponse, String> {
    let rows = board_task::list(&app.services().db).await.map_err(|e| e.to_string())?;
    Ok(rows.into_iter().map(Into::into).collect())
}

#[tauri::command]
pub async fn create_board_task(
    app: tauri::AppHandle,
    request: BoardTaskCreateRequest,
) -> Result<BoardTaskInfoResponse, String> {
    create(&app.services(), request).await
}

pub(crate) async fn create(
    services: &Services,
    request: BoardTaskCreateRequest,
) -> Result<BoardTaskInfoResponse, String> {
    let title = title_of(&request.title)?;
    let id = uuid::Uuid::new_v4().to_string();
    let row = services
        .db
        .write(async |tx| {
            // The project read under the write that files the card under it.
            if project_ops::get(tx, &request.project_id).await?.is_none() {
                return Ok(Err(format!("project `{}` not found", request.project_id)));
            }
            let row = board_task::insert(
                tx,
                &board_task::BoardTaskInsert {
                    id: &id,
                    project_id: &request.project_id,
                    source: BoardSource::Local,
                    title: &title,
                    request: request.request.0.as_deref(),
                    stage: request.stage,
                    now: now_ms(),
                },
            )
            .await?;
            Ok::<_, DbErr>(Ok(row))
        })
        .await
        .map_err(|e| e.to_string())??;
    announce(services, Some(&row.id));
    Ok(row.into())
}

#[tauri::command]
pub async fn attach_board_task(
    app: tauri::AppHandle,
    request: BoardTaskAttachRequest,
) -> Result<BoardTaskInfoResponse, String> {
    let services = app.services();
    Box::pin(attach(&services, request)).await
}

/// Attach an existing conversation to the agent board without creating a git
/// worktree.
///
/// - If the conversation has no `project_id`, `request.project_id` is required
///   and the conversation is filed under that project in the same write.
/// - When the conversation is idle (mutation lease acquired), writes the
///   one-shot `<board_attached>` `role = "context"` row immediately (settled
///   for native, pending ACP `Owed` delivery for hosted sessions).
/// - When a turn is currently running, leaves `head_message_id` untouched and
///   marks `attached_notified_at = None` so the next turn flushes the notice
///   at a safe boundary without forking the message tree.
pub(crate) async fn attach(
    services: &Services,
    request: BoardTaskAttachRequest,
) -> Result<BoardTaskInfoResponse, String> {
    let conv_id = request.conversation_id.trim().to_owned();
    if conv_id.is_empty() {
        return Err("conversation_id cannot be empty".into());
    }
    let mutation_lease = services
        .turns
        .try_acquire_mutations(std::slice::from_ref(&conv_id), "attaching to board")
        .ok();
    let can_write_context_now = mutation_lease.is_some();
    let card_id = uuid::Uuid::new_v4().to_string();
    let context_msg_id = uuid::Uuid::new_v4().to_string();
    let now = now_ms();

    let (row, updated_conversation) = services
        .db
        .write(async |tx| {
            let Some(conv) = conversation_ops::get(tx, &conv_id).await? else {
                return Ok::<_, DbErr>(Err(format!("conversation `{conv_id}` not found")));
            };
            if conv.parent_conversation_id.is_some() {
                return Ok(Err("sub-agent conversations cannot be attached to the board".into()));
            }
            if board_task::for_conversation(tx, &conv_id).await?.is_some() {
                return Ok(Err("this conversation is already on the board".into()));
            }
            if review_ops::for_conversation(tx, &conv_id).await?.is_some() {
                return Ok(Err(
                    "review track conversations are already linked under their card".into()
                ));
            }
            if conv.agent_kind.as_deref() == Some(meridian_core::remote_agent::AGENT_KIND) {
                return Ok(Err(
                    "remote agent conversations cannot be attached to the local board".into()
                ));
            }

            let (agent_kind, acp_agent_id) = if conv.agent_kind.as_deref() == Some("acp") {
                let agent_id = acp_session_ops::get(tx, &conv_id).await?.map(|s| s.agent_id);
                (BoardAgentKind::Acp, agent_id)
            } else {
                (BoardAgentKind::Native, None)
            };

            let (project_id, assigned_project) = match (conv.project_id.as_deref(), request.project_id.0.as_deref()) {
                (Some(existing), Some(requested)) if existing != requested => {
                    return Ok(Err("conversation already belongs to a different project".into()));
                }
                (Some(existing), _) => (existing.to_owned(), false),
                (None, Some(requested)) => (requested.to_owned(), true),
                (None, None) => {
                    return Ok(Err(
                        "select a project before attaching this conversation to the board".into()
                    ));
                }
            };

            let Some(project) = project_ops::get(tx, &project_id).await? else {
                return Ok(Err(format!("project `{project_id}` not found")));
            };
            if project.source_type != ProjectSource::Local {
                return Ok(Err(
                    "only conversations in local projects can be attached to the board".into()
                ));
            }

            if assigned_project {
                conversation_ops::update_project(tx, &conv_id, Some(project_id.clone()), now).await?;
            }

            let raw_title = conv
                .title
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned);
            let fallback_title = match raw_title {
                Some(t) => t,
                None => {
                    let history = message_ops::list(tx, &conv_id).await?;
                    history
                        .iter()
                        .find(|m| m.role == "user" && !m.content.trim().is_empty())
                        .and_then(|m| m.content.trim().lines().next())
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .unwrap_or("Untitled")
                        .to_owned()
                }
            };
            let title = match title_of(&fallback_title) {
                Ok(t) => t,
                Err(e) => return Ok(Err(e)),
            };

            let wrote_context = if can_write_context_now {
                let notice = format_board_attached_message(&title, request.stage, &project.name);
                message_ops::append_context(
                    tx,
                    &message_ops::ContextRowInsert {
                        id: &context_msg_id,
                        conversation_id: &conv_id,
                        content: &notice,
                        turn_id: None,
                        source: ATTACH_CONTEXT_SOURCE,
                        created_at: now,
                    },
                    conv.head_message_id.as_deref(),
                )
                .await?;
                true
            } else {
                false
            };

            let attached_notified_at = match (agent_kind, wrote_context) {
                (BoardAgentKind::Native, true) => Some(now),
                _ => None,
            };

            let row = board_task::insert_attached(
                tx,
                &board_task::BoardTaskAttachInsert {
                    id: &card_id,
                    project_id: &project_id,
                    conversation_id: &conv_id,
                    title: &title,
                    stage: request.stage,
                    agent_kind,
                    acp_agent_id: acp_agent_id.as_deref(),
                    attached_notified_at,
                    now,
                },
            )
            .await?;
            Ok(Ok((row, assigned_project || wrote_context)))
        })
        .await
        .map_err(|e| e.to_string())??;

    drop(mutation_lease);
    announce(services, Some(&row.id));
    if updated_conversation {
        let _ = services.events.emit_conversation_updated(&conv_id);
    }
    Ok(row.into())
}

#[tauri::command]
pub async fn update_board_task(
    app: tauri::AppHandle,
    request: BoardTaskUpdateRequest,
) -> Result<BoardTaskInfoResponse, String> {
    let services = app.services();
    let title = request.title.as_deref().map(title_of).transpose()?;
    let position = match request.position {
        Some(pos) => Some((pos.stage, usize::try_from(pos.index).map_err(|e| e.to_string())?)),
        None => None,
    };
    let has_content_patch = title.is_some() || request.request.is_some();
    let now = now_ms();
    let found = services
        .db
        .write(async |tx| {
            if has_content_patch {
                let change = board_task::BoardTaskChangeset {
                    title: title.as_deref(),
                    request: request.request.as_ref().map(|r| r.as_deref()),
                    now,
                };
                if board_task::update(tx, &request.id, &change).await? == 0 {
                    return Ok::<_, DbErr>(false);
                }
            }
            if let Some((stage, index)) = position {
                if !board_task::move_to(tx, &request.id, stage, index, now).await? {
                    return Ok(false);
                }
            } else if !has_content_patch && board_task::get(tx, &request.id).await?.is_none() {
                return Ok(false);
            }
            Ok(true)
        })
        .await
        .map_err(|e| e.to_string())?;
    if !found {
        return Err(format!("board card `{}` not found", request.id));
    }
    if position.is_some() {
        // The whole column was renumbered, not just this card.
        announce(&services, None);
    } else if has_content_patch {
        announce(&services, Some(&request.id));
    }
    card(&services, &request.id).await.map(Into::into)
}

#[tauri::command]
pub async fn start_board_task(
    app: tauri::AppHandle,
    request: BoardTaskStartRequest,
) -> Result<BoardTaskStartResponse, String> {
    let services = app.services();
    Box::pin(start(&services, request)).await
}

fn started<'a>(
    conversation_id: &'a str,
    agent_kind: BoardAgentKind,
    acp_agent_id: Option<&'a str>,
    dir: &'a str,
) -> board_task::BoardTaskStartChangeset<'a> {
    board_task::BoardTaskStartChangeset {
        conversation_id,
        agent_kind,
        acp_agent_id,
        worktree_path: dir,
        now: now_ms(),
    }
}

/// `set_started` answering 0 is a card started by someone else in between —
/// an error, so the write that made this conversation rolls back with it.
fn started_once(rows: u64) -> Result<(), DbErr> {
    if rows == 0 {
        return Err(DbErr::Custom("this card was started meanwhile".into()));
    }
    Ok(())
}

/// A native card's conversation and the card's claim on it, in the caller's
/// write: either both land or neither does. A card someone else started in
/// between rolls the conversation back with it.
async fn claim_native(
    tx: &meridian_core::db::sea::cap::WriteTx,
    task: &meridian_core::db::entity::board_task::Model,
    conversation_id: &str,
    dir: &str,
) -> Result<(), DbErr> {
    let default_assistant = assistant_ops::get_default(tx).await?;
    conversation_ops::create(
        tx,
        conversation_id,
        Some(&task.title),
        default_assistant.as_ref().map(|a| a.id.as_str()),
        Some(&task.project_id),
        now_ms(),
    )
    .await?;
    let rows = board_task::set_started(
        tx,
        &task.id,
        &started(conversation_id, BoardAgentKind::Native, None, dir),
    )
    .await?;
    started_once(rows)
}

pub(crate) async fn start(
    services: &Services,
    request: BoardTaskStartRequest,
) -> Result<BoardTaskStartResponse, String> {
    let task = card(services, &request.id).await?;
    if task.conversation_id.is_some() || task.worktree_removed_at.is_some() {
        return Err("this card has already been started".into());
    }
    // pool-read-before-write: the card and its project are read before the
    // worktree is checked out, which takes seconds and must hold no lock; the
    // write that claims the card admits only one that still has no
    // conversation (`set_started`), so a card started in between is refused
    // there and this start undoes its worktree.
    let project = project_ops::get(&services.db, &task.project_id)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("project `{}` not found", task.project_id))?;
    let Some(project_path) = project.path else {
        return Err("the card's project has no folder; give the project one before starting a card".into());
    };

    // The worktree first. The card's id names its directory: the branch, and
    // what it starts from, are the agent's to choose once it is in there.
    let name: String = task.id.chars().filter(char::is_ascii_alphanumeric).take(8).collect();
    let made = worktree::add_detached(std::path::Path::new(&project_path), &name, None)
        .await
        .map_err(|e| e.to_string())?;
    let dir = made.dir.to_string_lossy().into_owned();
    let undo_worktree = async || {
        if let Err(e) = worktree::remove(&made.dir, true).await {
            tracing::warn!(error = %e, "could not remove the worktree of a card that failed to start");
        }
    };

    let conversation_id = match request.agent_kind {
        // The conversation and the card's claim on it in one write: there is no
        // moment where the conversation exists and its turns would resolve to
        // the project's main checkout.
        BoardAgentKind::Native => {
            let id = uuid::Uuid::new_v4().to_string();
            let written = services
                .db
                .write(async |tx| claim_native(tx, &task, &id, &dir).await)
                .await;
            if let Err(e) = written {
                undo_worktree().await;
                return Err(e.to_string());
            }
            id
        }
        // A hosted ACP session is opened in the worktree, so its directory is the
        // session's own record; the card's claim follows, and a failure there
        // takes the session, its conversation and the worktree back.
        BoardAgentKind::Acp => {
            let resolved_agent = match meridian_core::acp::AcpAgentProfile::resolve(
                &services.db,
                &services.secrets,
                request.acp_agent_id.0.as_deref(),
            )
            .await
            {
                Ok(profile) => profile,
                Err(e) => {
                    undo_worktree().await;
                    return Err(e);
                }
            };
            let opening = SessionOpening {
                cwd: &dir,
                agent_id: Some(&resolved_agent.id),
                project: ProjectChoice::Explicit(Some(&task.project_id)),
                title: Some(&task.title),
            };
            let id = match meridian_core::acp::open_session_as(services, opening).await {
                Ok(id) => id,
                Err(e) => {
                    undo_worktree().await;
                    return Err(e);
                }
            };
            let claimed = services
                .db
                .write(async |tx| {
                    let rows = board_task::set_started(
                        tx,
                        &task.id,
                        &started(&id, BoardAgentKind::Acp, Some(&resolved_agent.id), &dir),
                    )
                    .await?;
                    started_once(rows)
                })
                .await;
            if let Err(e) = claimed {
                services.acp.close(&id).await;
                let _ = services
                    .db
                    .write(async |tx| conversation_ops::delete(tx, &id).await)
                    .await;
                undo_worktree().await;
                return Err(e.to_string());
            }
            id
        }
    };

    announce(services, Some(&task.id));
    let _ = services.events.emit_conversation_updated(&conversation_id);
    let conversation = conversation_ops::get(&services.db, &conversation_id)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("conversation `{conversation_id}` not found"))?;
    Ok(BoardTaskStartResponse {
        task: card(services, &task.id).await?.into(),
        conversation: conversation.try_into()?,
    })
}

#[tauri::command]
pub async fn delete_board_task_worktree(
    app: tauri::AppHandle,
    request: BoardTaskWorktreeDeleteRequest,
) -> Result<BoardTaskInfoResponse, String> {
    let services = app.services();
    Box::pin(remove_worktree(&services, &request.id)).await
}

/// A person removing a card's worktree. Refused while the agent is working,
/// and — by `worktree::remove` — while the worktree holds uncommitted changes
/// or commits no branch holds. The card moves to done: it has nowhere left to
/// work, and its conversation is refused by the resolver from now on.
pub(crate) async fn remove_worktree(services: &Services, id: &str) -> Result<BoardTaskInfoResponse, String> {
    let task = card(services, id).await?;
    let Some(path) = task.worktree_path.clone() else {
        return Err("this card has no worktree".into());
    };
    // No turn may start on the conversation while its directory goes away.
    let _lease = match task.conversation_id.as_deref() {
        Some(conversation_id) => Some(
            services
                .turns
                .try_acquire_mutations(&[conversation_id.to_owned()], "removing its worktree")
                .map_err(|busy| busy.to_string())?,
        ),
        None => None,
    };
    // A hosted agent's process stands in the worktree, and Windows will not
    // delete a directory a process is standing in. Close any active reviews on
    // this card first so hosted reviewers and mutation worktrees release it.
    // pool-read-before-write: list review tracks before closing ACP processes
    // and removing git worktrees, which must hold no DB write lock.
    let reviews = review_ops::list_for_task(&services.db, id)
        .await
        .map_err(|e| e.to_string())?;
    if let Some(coord) = services.board_collab.get() {
        for rev in &reviews {
            if matches!(rev.status, BoardReviewStatus::Running | BoardReviewStatus::Blocked)
                || rev.mutation_worktree_path.is_some()
            {
                let _ = coord.close_review(&rev.id).await;
            }
        }
    }
    if let Some(conversation_id) = task.conversation_id.as_deref() {
        services.acp.close(conversation_id).await;
        services.board_locks.release_all_for_conversation(conversation_id);
    }
    match worktree::remove(std::path::Path::new(&path), false).await {
        Ok(()) => {}
        Err(worktree::WorktreeError::Missing(_)) => {
            // The directory is already gone on disk (deleted or pruned outside
            // Meridian). Prune any stale `.git/worktrees/*` admin entry in the
            // project's main checkout (best-effort) so the card isn't trapped.
            // pool-read-before-write: prune runs `git worktree prune` subprocess
            // I/O before opening the write transaction that clears the card.
            if let Ok(Some(project)) = project_ops::get(&services.db, &task.project_id).await
                && let Some(project_path) = project.path.as_deref()
            {
                let _ = worktree::prune(std::path::Path::new(project_path)).await;
            }
        }
        Err(e) => return Err(e.to_string()),
    }
    services
        .db
        .write(async |tx| {
            board_task::clear_worktree(tx, id, now_ms()).await?;
            board_task::move_to(tx, id, BoardStage::Done, usize::MAX, now_ms()).await
        })
        .await
        .map_err(|e| e.to_string())?;
    announce(services, None);
    card(services, id).await.map(Into::into)
}

#[tauri::command]
pub async fn delete_board_task(app: tauri::AppHandle, request: BoardTaskDeleteRequest) -> Result<(), String> {
    let services = app.services();
    Box::pin(delete(&services, &request.id)).await
}

/// Stop active review sessions and release board locks for every review track
/// belonging to `task_id`, returning their conversation ids so the caller can
/// prepare and delete them together in one atomic database transaction.
pub(crate) async fn prepare_reviews_for_card_delete(services: &Services, task_id: &str) -> Result<Vec<String>, String> {
    let reviews = review_ops::list_for_task(&services.db, task_id)
        .await
        .map_err(|e| e.to_string())?;
    if let Some(coord) = services.board_collab.get() {
        for rev in &reviews {
            if matches!(rev.status, BoardReviewStatus::Running | BoardReviewStatus::Blocked)
                || rev.mutation_worktree_path.is_some()
            {
                let _ = coord.close_review(&rev.id).await;
            }
        }
    }
    let mut review_conv_ids = Vec::with_capacity(reviews.len());
    for rev in &reviews {
        services.board_locks.release_all_for_conversation(&rev.conversation_id);
        review_conv_ids.push(rev.conversation_id.clone());
    }
    Ok(review_conv_ids)
}

/// Post-commit UI notifications after a board card (and its review/author
/// conversations) have been deleted.
pub(crate) fn emit_card_deleted_events(
    services: &Services,
    deleted_author_conversation: Option<&str>,
    review_conv_ids: &[String],
) {
    announce(services, None);
    // The sidebar refetches on this channel. `board-updated` only reloads cards.
    if let Some(cid) = deleted_author_conversation {
        let _ = services.events.emit_conversation_updated(cid);
    }
    for cid in review_conv_ids {
        let _ = services.events.emit_conversation_updated(cid);
    }
}

/// A card that never started goes alone. An attached card (`source == Attached`)
/// detaches from the board without deleting its underlying conversation. A local
/// started card goes with its conversation, and only once its worktree has been
/// removed: the card alone would leave a conversation the resolver sends to the
/// main checkout.
///
/// External process shutdown and turn-lease acquisition happen first outside any
/// database transaction; all conversation-tree deletions and the `board_tasks`
/// delete then commit atomically in one `Db::write` transaction, followed by
/// post-commit directory cleanup and UI events.
pub(crate) async fn delete(services: &Services, id: &str) -> Result<(), String> {
    let task = card(services, id).await?;
    if task.worktree_path.is_some() {
        return Err("remove the card's worktree before deleting it".into());
    }
    // pool-read-before-write: stop review sessions and prepare conversation
    // leases/processes outside the write lock; the write transaction below
    // re-reads the card under the lock to close TOCTOU.
    let review_conv_ids = prepare_reviews_for_card_delete(services, id).await?;
    let deleted_author_conversation = if task.source == BoardSource::Attached {
        if let Some(cid) = task.conversation_id.as_deref() {
            services.board_locks.release_all_for_conversation(cid);
        }
        None
    } else {
        if let Some(cid) = task.conversation_id.as_deref() {
            services.board_locks.release_all_for_conversation(cid);
        }
        task.conversation_id.clone()
    };

    let mut roots = review_conv_ids.clone();
    if let Some(cid) = deleted_author_conversation.as_ref() {
        roots.push(cid.clone());
    }
    let prepared = crate::commands::conversation::prepare_conversation_trees_delete(services, &roots).await?;

    let extra_reviews = services
        .db
        .write(async |tx| {
            if let Some(live) = board_task::get(tx, id).await?
                && live.worktree_path.is_some()
            {
                return Ok::<_, DbErr>(Err("remove the card's worktree before deleting it".to_string()));
            }
            let mut extra_reviews = Vec::new();
            let live_reviews = review_ops::list_for_task(tx, id).await?;
            for rev in live_reviews {
                if !roots.iter().any(|r| r == &rev.conversation_id) {
                    roots.push(rev.conversation_id.clone());
                    extra_reviews.push(rev.conversation_id);
                }
            }
            if !roots.is_empty() {
                conversation_ops::delete_trees(tx, &roots).await?;
            }
            board_task::delete(tx, id).await?;
            Ok(Ok(extra_reviews))
        })
        .await
        .map_err(|e| e.to_string())??;

    prepared.cleanup_files().await?;
    let mut all_reviews = review_conv_ids;
    all_reviews.extend(extra_reviews);
    emit_card_deleted_events(services, deleted_author_conversation.as_deref(), &all_reviews);
    Ok(())
}

#[tauri::command]
pub async fn list_board_task_reviews(app: tauri::AppHandle) -> Result<BoardTaskReviewListResponse, String> {
    let rows = review_ops::list_all(&app.services().db)
        .await
        .map_err(|e| e.to_string())?;
    Ok(rows.into_iter().map(Into::into).collect())
}

#[tauri::command]
pub async fn start_board_task_review(
    app: tauri::AppHandle,
    request: BoardTaskReviewStartRequest,
) -> Result<BoardTaskReviewInfoResponse, String> {
    let services = app.services();
    Box::pin(start_review(&services, request)).await
}

async fn start_review(
    services: &Services,
    request: BoardTaskReviewStartRequest,
) -> Result<BoardTaskReviewInfoResponse, String> {
    let coord = services
        .board_collab
        .get()
        .ok_or_else(|| "board collaboration coordinator is not initialized".to_owned())?;
    let summary = request.summary.trim();
    if summary.is_empty() {
        return Err("review summary cannot be empty".into());
    }
    let row = coord
        .request_review(
            &request.task_id,
            ReviewRequestInput {
                kind: request.kind,
                summary: summary.to_owned(),
                focus_points: request.focus_points.0,
                need_mutation_worktree: request.need_mutation_worktree,
                runner_override: None,
            },
        )
        .await?;
    Ok(row.into())
}

#[tauri::command]
pub async fn close_board_task_review(
    app: tauri::AppHandle,
    request: BoardTaskReviewCloseRequest,
) -> Result<(), String> {
    let services = app.services();
    Box::pin(close_review(&services, &request.review_id)).await
}

async fn close_review(services: &Services, review_id: &str) -> Result<(), String> {
    let coord = services
        .board_collab
        .get()
        .ok_or_else(|| "board collaboration coordinator is not initialized".to_owned())?;
    coord.close_review(review_id).await
}

#[tauri::command]
pub async fn list_board_locks(
    app: tauri::AppHandle,
    request: BoardLockListRequest,
) -> Result<BoardLockListResponse, String> {
    let locks = app.services().board_locks.list(request.project_id.0.as_deref());
    Ok(locks.into_iter().map(Into::into).collect())
}

#[tauri::command]
pub async fn delete_board_lock(app: tauri::AppHandle, request: BoardLockDeleteRequest) -> Result<(), String> {
    let services = app.services();
    services.board_locks.force_clear(&request.project_id, &request.name)?;
    announce(&services, None);
    Ok(())
}

async fn build_review_config_response(
    services: &Services,
    project_id: Option<&str>,
) -> Result<BoardReviewConfigInfoResponse, String> {
    let own = review_ops::get_config(&services.db, project_id)
        .await
        .map_err(|e| e.to_string())?;
    let effective = match project_id {
        Some(pid) => review_ops::resolve_effective_config(&services.db, pid)
            .await
            .map_err(|e| e.to_string())?,
        None => review_ops::resolve_global_config(own.as_ref()),
    };
    Ok(BoardReviewConfigInfoResponse {
        project_id: project_id.map(str::to_owned),
        has_override: project_id.is_some() && own.is_some(),
        own: own.map(Into::into),
        pair: effective.pair.into(),
        final_gate: effective.final_gate.into(),
        lark_notify_enabled: effective.lark_notify_enabled,
        lark_notify_receive_id: effective.lark_notify_receive_id,
        lark_notify_after_secs: effective.lark_notify_after_secs,
    })
}

fn normalize_native_model_pair(
    role: &str,
    kind: Option<BoardAgentKind>,
    provider_id: Option<&str>,
    model: Option<&str>,
) -> Result<(Option<String>, Option<String>), String> {
    if kind != Some(BoardAgentKind::Native) {
        return Ok((None, None));
    }
    let provider = provider_id.map(str::trim).filter(|s| !s.is_empty());
    let model = model.map(str::trim).filter(|s| !s.is_empty());
    match (provider, model) {
        (None, None) => Ok((None, None)),
        (Some(p), Some(m)) => Ok((Some(p.to_owned()), Some(m.to_owned()))),
        (Some(_), None) | (None, Some(_)) => Err(format!(
            "{role} reviewer model override requires both a provider and a model"
        )),
    }
}

#[tauri::command]
pub async fn get_board_review_config(
    app: tauri::AppHandle,
    request: BoardReviewConfigReadRequest,
) -> Result<BoardReviewConfigInfoResponse, String> {
    build_review_config_response(&app.services(), request.project_id.0.as_deref()).await
}

#[tauri::command]
pub async fn set_board_review_config(
    app: tauri::AppHandle,
    request: BoardReviewConfigUpdateRequest,
) -> Result<BoardReviewConfigInfoResponse, String> {
    set_review_config(&app.services(), request).await
}

async fn set_review_config(
    services: &Services,
    request: BoardReviewConfigUpdateRequest,
) -> Result<BoardReviewConfigInfoResponse, String> {
    let project_id = request.project_id.0.clone();
    let (pair_provider_id, pair_model) = normalize_native_model_pair(
        "pair",
        request.pair_agent_kind.0,
        request.pair_provider_id.0.as_deref(),
        request.pair_model.0.as_deref(),
    )?;
    let (final_provider_id, final_model) = normalize_native_model_pair(
        "final gate",
        request.final_agent_kind.0,
        request.final_provider_id.0.as_deref(),
        request.final_model.0.as_deref(),
    )?;
    let delay = request.lark_notify_after_secs.clamp(0, 86_400);
    let receive_id = request
        .lark_notify_receive_id
        .0
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    services
        .db
        .write(async |tx| {
            if let Some(pid) = project_id.as_deref()
                && project_ops::get(tx, pid).await?.is_none()
            {
                return Ok::<_, DbErr>(Err(format!("project `{pid}` not found")));
            }
            for provider_id in [pair_provider_id.as_deref(), final_provider_id.as_deref()]
                .into_iter()
                .flatten()
            {
                if provider_ops::get(tx, provider_id).await?.is_none() {
                    return Ok(Err(format!("provider `{provider_id}` not found")));
                }
            }
            review_ops::upsert_config(
                tx,
                &review_ops::BoardReviewConfigUpsert {
                    project_id: project_id.as_deref(),
                    pair_agent_kind: request.pair_agent_kind.0,
                    pair_acp_agent_id: request.pair_acp_agent_id.0.as_deref(),
                    pair_provider_id: pair_provider_id.as_deref(),
                    pair_model: pair_model.as_deref(),
                    final_agent_kind: request.final_agent_kind.0,
                    final_acp_agent_id: request.final_acp_agent_id.0.as_deref(),
                    final_provider_id: final_provider_id.as_deref(),
                    final_model: final_model.as_deref(),
                    lark_notify_enabled: request.lark_notify_enabled,
                    lark_notify_receive_id: receive_id.as_deref(),
                    lark_notify_after_secs: delay,
                    now: now_ms(),
                },
            )
            .await?;
            Ok(Ok(()))
        })
        .await
        .map_err(|e| e.to_string())??;
    announce(services, None);
    build_review_config_response(services, project_id.as_deref()).await
}

#[tauri::command]
pub async fn delete_board_review_config(
    app: tauri::AppHandle,
    request: BoardReviewConfigDeleteRequest,
) -> Result<(), String> {
    let services = app.services();
    services
        .db
        .write(async |tx| review_ops::delete_project_override(tx, &request.project_id).await)
        .await
        .map_err(|e| e.to_string())?;
    announce(&services, None);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use meridian_core::db::sea::cap::Db;
    use meridian_core::db::sea::sea_test_db;

    async fn board() -> (Db, meridian_core::db::entity::board_task::Model) {
        let db = sea_test_db().await;
        let card = db
            .write(async |tx| {
                project_ops::create(
                    tx,
                    meridian_core::db::entity::project::Model {
                        id: "p".into(),
                        name: "repo".into(),
                        path: Some("/r".into()),
                        source_type: meridian_core::db::entity::project::ProjectSource::Local,
                        source_id: None,
                        channel_kind: None,
                        assistant_id: None,
                        description: None,
                        created_at: 1,
                        updated_at: 1,
                    },
                )
                .await?;
                board_task::insert(
                    tx,
                    &board_task::BoardTaskInsert {
                        id: "t1",
                        project_id: "p",
                        source: BoardSource::Local,
                        title: "fix the login loop",
                        request: None,
                        stage: BoardStage::Backlog,
                        now: 1,
                    },
                )
                .await
            })
            .await
            .unwrap();
        (db, card)
    }

    #[test]
    fn a_title_is_trimmed_bounded_and_required() {
        assert_eq!(title_of("  fix it  ").unwrap(), "fix it");
        assert_eq!(title_of(&"x".repeat(200)).unwrap().chars().count(), TITLE_LIMIT);
        assert!(title_of("   ").is_err());
    }

    /// The conversation and the card's claim land together: the card is
    /// running, works in the worktree, and its conversation resolves there.
    #[tokio::test]
    async fn a_native_card_is_claimed_with_its_conversation() {
        let (db, card) = board().await;
        db.write(async |tx| claim_native(tx, &card, "c1", "/r.worktrees/t1").await)
            .await
            .unwrap();
        let card = board_task::get(&db, "t1").await.unwrap().unwrap();
        assert_eq!(
            (card.stage, card.conversation_id.as_deref(), card.agent_kind),
            (BoardStage::Running, Some("c1"), Some(BoardAgentKind::Native))
        );
        let conversation = conversation_ops::get(&db, "c1").await.unwrap().unwrap();
        assert_eq!(
            (conversation.title.as_deref(), conversation.project_id.as_deref()),
            (Some("fix the login loop"), Some("p"))
        );
        assert_eq!(
            meridian_core::workspace::resolve_workspace_dir(&db, "c1")
                .await
                .unwrap(),
            Some(std::path::PathBuf::from("/r.worktrees/t1"))
        );
    }

    /// A card already started: the second claim fails and its conversation is
    /// not left behind — a conversation without the card's claim would resolve
    /// to the project's main checkout.
    #[tokio::test]
    async fn a_second_claim_takes_its_conversation_back_with_it() {
        let (db, card) = board().await;
        db.write(async |tx| claim_native(tx, &card, "c1", "/r.worktrees/t1").await)
            .await
            .unwrap();
        let second = db.write(async |tx| claim_native(tx, &card, "c2", "/r.worktrees/t1").await);
        assert!(second.await.is_err());
        assert_eq!(conversation_ops::get(&db, "c2").await.unwrap(), None);
    }

    /// A card whose worktree directory was deleted outside Meridian must still
    /// be removable (clearing `worktree_path` and moving to `Done`), whereas an
    /// existing non-git directory at `worktree_path` must still be refused.
    #[tokio::test]
    async fn remove_worktree_recovers_when_directory_is_already_missing_but_refuses_stray_dir() {
        let dir = tempfile::tempdir().unwrap();
        let services = meridian_core::services::bare_services(dir.path()).await;

        let missing_wt = dir.path().join("missing-wt");
        let missing_str = missing_wt.to_string_lossy().into_owned();
        let stray_wt = dir.path().join("stray-dir");
        std::fs::create_dir_all(&stray_wt).unwrap();
        let stray_str = stray_wt.to_string_lossy().into_owned();

        services
            .db
            .write(async |tx| {
                project_ops::create(
                    tx,
                    meridian_core::db::entity::project::Model {
                        id: "p".into(),
                        name: "repo".into(),
                        path: Some(dir.path().to_string_lossy().into_owned()),
                        source_type: meridian_core::db::entity::project::ProjectSource::Local,
                        source_id: None,
                        channel_kind: None,
                        assistant_id: None,
                        description: None,
                        created_at: 1,
                        updated_at: 1,
                    },
                )
                .await?;
                for (card_id, conv_id, wt_path) in [
                    ("t-missing", "c-missing", missing_str.as_str()),
                    ("t-stray", "c-stray", stray_str.as_str()),
                ] {
                    let row = board_task::insert(
                        tx,
                        &board_task::BoardTaskInsert {
                            id: card_id,
                            project_id: "p",
                            source: BoardSource::Local,
                            title: card_id,
                            request: None,
                            stage: BoardStage::Backlog,
                            now: 1,
                        },
                    )
                    .await?;
                    claim_native(tx, &row, conv_id, wt_path).await?;
                }
                Ok::<_, DbErr>(())
            })
            .await
            .unwrap();

        let cleared = remove_worktree(&services, "t-missing").await.unwrap();
        assert_eq!(cleared.worktree_path, None);
        assert!(cleared.worktree_removed_at.is_some());
        assert_eq!(cleared.stage, BoardStage::Done);

        let err = remove_worktree(&services, "t-stray").await.unwrap_err();
        assert!(
            err.contains("is not inside a git repository"),
            "unexpected error: {err}"
        );
    }

    #[tokio::test]
    async fn attach_existing_conversation_files_project_notifies_and_detaches_without_deleting_conversation() {
        let dir = tempfile::tempdir().unwrap();
        let services = meridian_core::services::bare_services(dir.path()).await;

        services
            .db
            .write(async |tx| {
                project_ops::create(
                    tx,
                    meridian_core::db::entity::project::Model {
                        id: "p1".into(),
                        name: "demo-repo".into(),
                        path: Some(dir.path().to_string_lossy().into_owned()),
                        source_type: ProjectSource::Local,
                        source_id: None,
                        channel_kind: None,
                        assistant_id: None,
                        description: None,
                        created_at: 1,
                        updated_at: 1,
                    },
                )
                .await?;
                conversation_ops::create(tx, "c-loose", Some("Quick feature idea"), None, None, 1).await?;
                conversation_ops::create(tx, "c-busy", Some("Mid-turn chat"), None, Some("p1"), 2).await?;
                Ok::<_, DbErr>(())
            })
            .await
            .unwrap();

        // Missing project_id for an unfiled conversation is refused.
        let missing_proj = attach(
            &services,
            BoardTaskAttachRequest {
                conversation_id: "c-loose".into(),
                project_id: RequiredNullable(None),
                stage: BoardStage::Running,
            },
        )
        .await
        .unwrap_err();
        assert!(missing_proj.contains("select a project"), "{missing_proj}");

        // Idle native conversation: filed into p1, context row written immediately, settled.
        let attached = attach(
            &services,
            BoardTaskAttachRequest {
                conversation_id: "c-loose".into(),
                project_id: RequiredNullable(Some("p1".into())),
                stage: BoardStage::Running,
            },
        )
        .await
        .unwrap();
        assert_eq!(attached.source, BoardSource::Attached);
        assert_eq!(attached.worktree_path, None);
        assert_eq!(attached.worktree_removed_at, None);
        assert_eq!(attached.project_id, "p1");
        assert_eq!(attached.title, "Quick feature idea");

        let conv = conversation_ops::get(&services.db, "c-loose").await.unwrap().unwrap();
        assert_eq!(conv.project_id.as_deref(), Some("p1"));
        let msgs = message_ops::list(&services.db, "c-loose").await.unwrap();
        assert_eq!(msgs.len(), 1);
        assert_eq!(msgs[0].role, "context");
        assert_eq!(msgs[0].source.as_deref(), Some(ATTACH_CONTEXT_SOURCE));
        assert!(msgs[0].content.contains("<board_attached"));

        let stored_card = board_task::get(&services.db, &attached.id).await.unwrap().unwrap();
        assert!(stored_card.attached_notified_at.is_some());

        // Attaching the same conversation a second time is refused.
        let dup = attach(
            &services,
            BoardTaskAttachRequest {
                conversation_id: "c-loose".into(),
                project_id: RequiredNullable(Some("p1".into())),
                stage: BoardStage::Running,
            },
        )
        .await
        .unwrap_err();
        assert!(dup.contains("already on the board"), "{dup}");

        // Deleting an attached card removes the card row while keeping the conversation.
        delete(&services, &attached.id).await.unwrap();
        assert!(board_task::get(&services.db, &attached.id).await.unwrap().is_none());
        assert!(conversation_ops::get(&services.db, "c-loose").await.unwrap().is_some());

        // Mid-turn native attach: skips touching head_message_id until next turn flushes it.
        let lease = services
            .turns
            .try_acquire_turn_with(
                "c-busy",
                meridian_core::turn::TurnOrigin::Desktop,
                "turn-1".into(),
                tokio_util::sync::CancellationToken::new(),
            )
            .unwrap();
        let busy_card = attach(
            &services,
            BoardTaskAttachRequest {
                conversation_id: "c-busy".into(),
                project_id: RequiredNullable(Some("p1".into())),
                stage: BoardStage::Running,
            },
        )
        .await
        .unwrap();
        assert!(message_ops::list(&services.db, "c-busy").await.unwrap().is_empty());
        assert!(
            board_task::get(&services.db, &busy_card.id)
                .await
                .unwrap()
                .unwrap()
                .attached_notified_at
                .is_none()
        );
        drop(lease);

        // Next turn flushes the pending context notice once and only once.
        let flushed_first = meridian_core::board_collab::flush_pending_attach_context(&services.db, "c-busy", 100)
            .await
            .unwrap();
        assert!(flushed_first);
        let flushed_second = meridian_core::board_collab::flush_pending_attach_context(&services.db, "c-busy", 200)
            .await
            .unwrap();
        assert!(!flushed_second);
        let busy_msgs = message_ops::list(&services.db, "c-busy").await.unwrap();
        assert_eq!(busy_msgs.len(), 1);
        assert_eq!(busy_msgs[0].role, "context");
        assert_eq!(busy_msgs[0].source.as_deref(), Some(ATTACH_CONTEXT_SOURCE));
    }

    #[tokio::test]
    async fn set_review_config_requires_complete_provider_model_pair_and_valid_provider() {
        let dir = tempfile::tempdir().unwrap();
        let services = meridian_core::services::bare_services(dir.path()).await;

        services
            .db
            .write(async |tx| {
                provider_ops::create(
                    tx,
                    meridian_core::db::entity::provider::Model {
                        id: "prov-1".into(),
                        name: "OpenAI".into(),
                        provider_type: meridian_core::provider::registry::ProviderType::Openai,
                        base_url: "https://api.openai.com/v1".into(),
                        is_enabled: meridian_core::db::types::SqlBool::TRUE,
                        sort_order: 0,
                        created_at: 1,
                        updated_at: 1,
                        api_format: meridian_core::provider::registry::ApiFormat::Responses,
                        catalog_id: Some("openai".into()),
                        credential_kind: meridian_core::provider::registry::CredentialKind::ApiKey,
                        transport_profile: meridian_core::provider::registry::TransportProfile::Standard,
                        icon: None,
                        codex_request_shape: meridian_core::db::types::SqlBool::FALSE,
                        local_backend: None,
                        capability_domain: meridian_core::provider::CapabilityDomain::Chat,
                        config_json: None,
                    },
                )
                .await?;
                Ok::<_, DbErr>(())
            })
            .await
            .unwrap();

        // Bare model without provider is rejected.
        let bare_model = set_review_config(
            &services,
            BoardReviewConfigUpdateRequest {
                project_id: RequiredNullable(None),
                pair_agent_kind: RequiredNullable(Some(BoardAgentKind::Native)),
                pair_acp_agent_id: RequiredNullable(None),
                pair_provider_id: RequiredNullable(None),
                pair_model: RequiredNullable(Some("gpt-6.3-astra".into())),
                final_agent_kind: RequiredNullable(Some(BoardAgentKind::Native)),
                final_acp_agent_id: RequiredNullable(None),
                final_provider_id: RequiredNullable(None),
                final_model: RequiredNullable(None),
                lark_notify_enabled: false,
                lark_notify_receive_id: RequiredNullable(None),
                lark_notify_after_secs: 180,
            },
        )
        .await
        .unwrap_err();
        assert!(
            bare_model.contains("requires both a provider and a model"),
            "{bare_model}"
        );

        // Unknown provider is rejected.
        let unknown_provider = set_review_config(
            &services,
            BoardReviewConfigUpdateRequest {
                project_id: RequiredNullable(None),
                pair_agent_kind: RequiredNullable(Some(BoardAgentKind::Native)),
                pair_acp_agent_id: RequiredNullable(None),
                pair_provider_id: RequiredNullable(Some("prov-missing".into())),
                pair_model: RequiredNullable(Some("gpt-6.3-astra".into())),
                final_agent_kind: RequiredNullable(Some(BoardAgentKind::Native)),
                final_acp_agent_id: RequiredNullable(None),
                final_provider_id: RequiredNullable(None),
                final_model: RequiredNullable(None),
                lark_notify_enabled: false,
                lark_notify_receive_id: RequiredNullable(None),
                lark_notify_after_secs: 180,
            },
        )
        .await
        .unwrap_err();
        assert!(
            unknown_provider.contains("provider `prov-missing` not found"),
            "{unknown_provider}"
        );

        // Complete valid pair succeeds and round-trips through get_review_config.
        let saved = set_review_config(
            &services,
            BoardReviewConfigUpdateRequest {
                project_id: RequiredNullable(None),
                pair_agent_kind: RequiredNullable(Some(BoardAgentKind::Native)),
                pair_acp_agent_id: RequiredNullable(None),
                pair_provider_id: RequiredNullable(Some("prov-1".into())),
                pair_model: RequiredNullable(Some("gpt-6.3-astra".into())),
                final_agent_kind: RequiredNullable(Some(BoardAgentKind::Native)),
                final_acp_agent_id: RequiredNullable(None),
                final_provider_id: RequiredNullable(None),
                final_model: RequiredNullable(None),
                lark_notify_enabled: false,
                lark_notify_receive_id: RequiredNullable(None),
                lark_notify_after_secs: 180,
            },
        )
        .await
        .unwrap();
        assert_eq!(saved.pair.provider_id.as_deref(), Some("prov-1"));
        assert_eq!(saved.pair.model.as_deref(), Some("gpt-6.3-astra"));
        assert_eq!(saved.final_gate.provider_id, None);
        assert_eq!(saved.final_gate.model, None);
    }
}
