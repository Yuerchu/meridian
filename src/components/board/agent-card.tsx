// One card: collapsed to a status line, or open in place with everything
// needed to answer it. Nothing here opens an overlay — the point of the board
// is that every agent stays in view while you answer one.
import './agent-card.css'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button as RacButton } from 'react-aria-components'
import { ArrowRight, ChevronDown, GitBranch, Message } from '@keyline-icons/react/two-tone'

import { api } from '@/api'
import { Badge } from '@/components/yuerchu-ui/components/badge/badge'
import { Button } from '@/components/yuerchu-ui/components/button/button'
import { Segment, SegmentedControl } from '@/components/yuerchu-ui/components/segmented-control/segmented-control'
import { ToolCallBlock } from '@/components/chat/tool-call-block'
import type { ConfirmOptions } from '@/hooks/use-confirm'
import { TranscriptConversationProvider } from '@/hooks/use-transcript-conversation'
import { titleIfTruncated } from '@/lib/truncation'
import { useConversationStore, type AttentionItem } from '@/stores/conversation-store'
import { useBoardStore } from '@/stores/board-store'
import { usePlanReviewStore } from '@/stores/plan-review-store'
import { useSplitLayoutStore } from '@/stores/split-layout-store'
import type { BoardReviewKind, BoardReviewStatus, BoardTaskInfoResponse, ToolCallDisplay } from '@/types'
import { agentStateOf, type AgentState } from './agent-state'
import { ConversationComposer, StartComposer } from './card-composer'
import { InlineDecision } from './inline-decision'
import { StateIcon } from './state-icon'

/** What git said about the card's worktree: a branch, still detached
 *  (`name: null`), or nothing it could answer — a worktree git cannot read
 *  says nothing about a branch, and the card shows no badge rather than a
 *  "no branch yet" that would be a guess. */
type BranchReading = { kind: 'unread' } | { kind: 'read'; name: string | null } | { kind: 'unreadable' }

/** Asked again when the agent's state changes, which is when a branch could
 *  have appeared. */
function useWorktreeBranch(conversationId: string | null, hasWorktree: boolean, stateKind: AgentState['kind']) {
  const [branch, setBranch] = useState<BranchReading>({ kind: 'unread' })
  useEffect(() => {
    if (conversationId === null || !hasWorktree) return
    let cancelled = false
    api.workspace.getGitStatus({ conversation_id: conversationId }).then(
      (status) => {
        if (cancelled) return
        setBranch(status.state === 'ok' ? { kind: 'read', name: status.branch } : { kind: 'unreadable' })
      },
      () => {
        if (!cancelled) setBranch({ kind: 'unreadable' })
      },
    )
    return () => {
      cancelled = true
    }
  }, [conversationId, hasWorktree, stateKind])
  return branch
}

/** The call a waiting question is about, as the transcript holds it: the real
 *  block carries what the queue entry does not (its diff, an escalation). */
function useWaitingCall(conversationId: string | null, item: AttentionItem | null): ToolCallDisplay | null {
  return useConversationStore((s) => {
    if (conversationId === null || item === null || item.kind === 'plan_review') return null
    const messages = s.sessions[conversationId]?.messages
    if (!messages) return null
    for (let i = messages.length - 1; i >= 0; i--) {
      for (const block of messages[i]._blocks ?? []) {
        if (block.type === 'tool_call' && block.data.approval_id === item.approvalId) return block.data
      }
    }
    return null
  })
}

function StatusLine({ state }: { state: AgentState }) {
  const { t } = useTranslation()
  let label: string
  let detail: string | null = null
  switch (state.kind) {
    case 'idle':
      return null
    case 'working':
      label = t('board.state.working')
      detail = state.step
      break
    case 'approval':
      label = t('board.state.approval')
      break
    case 'question':
      label = t('board.state.question')
      break
    case 'failed':
      label = t('board.state.failed')
      detail = state.reason
      break
    case 'finished':
      label = state.stopped ? t('board.state.stopped') : t('board.state.finished')
      detail = state.summary
      break
  }
  return (
    <div
      data-slot="board-card-status"
      data-state={state.kind}
      data-stopped={state.kind === 'finished' && state.stopped ? true : undefined}
      className="m-board-card__status"
    >
      <span className="m-board-card__status-label">
        <StateIcon state={state} />
        {label}
      </span>
      {detail && (
        <span onPointerEnter={titleIfTruncated} className="m-board-card__status-detail">
          {detail}
        </span>
      )}
    </div>
  )
}

function reloadBoard() {
  return useBoardStore.getState().load()
}

/** After the card row is gone: reload the board, and if it had a conversation,
 *  refresh the sidebar and leave that transcript if it is open. `board-updated`
 *  only reloads cards; deleting the conversation does not announce itself. */
export async function settleAfterCardDeleted(conversationId: string | null) {
  await reloadBoard()
  if (conversationId === null) return
  await useConversationStore.getState().refreshConversations()
  useConversationStore.getState().removeSession(conversationId)
  useSplitLayoutStore.getState().removeConversation(conversationId)
  if (useConversationStore.getState().activeId === conversationId) {
    useConversationStore.getState().setActiveId(null)
  }
}

export interface AgentCardProps {
  task: BoardTaskInfoResponse
  cardAttention: readonly AttentionItem[]
  expanded: boolean
  focused: boolean
  onToggle: () => void
  onOpenConversation: (conversationId: string) => void
  onError: (error: string) => void
  confirm: (options: ConfirmOptions) => Promise<boolean>
}

function reviewBadgeTone(status: BoardReviewStatus): 'accent' | 'warning' | 'success' | 'neutral' {
  switch (status) {
    case 'running':
      return 'accent'
    case 'blocked':
      return 'warning'
    case 'resolved':
      return 'success'
    case 'closed':
      return 'neutral'
  }
}

export function AgentCard({
  task,
  cardAttention,
  expanded,
  focused,
  onToggle,
  onOpenConversation,
  onError,
  confirm,
}: AgentCardProps) {
  const { t } = useTranslation()
  const conversationId = task.conversation_id
  const session = useConversationStore((s) => (conversationId === null ? undefined : s.sessions[conversationId]))
  const state = agentStateOf(t, task, session, cardAttention)
  const reviews = useBoardStore((s) => s.reviews)
  const locks = useBoardStore((s) => s.locks)
  const attention = useConversationStore((s) => s.attention)
  const [activeTab, setActiveTab] = useState<'author' | 'review'>('author')
  const [reviewBusy, setReviewBusy] = useState(false)

  const taskReviews = reviews.filter((r) => r.task_id === task.id)
  const latestReview = taskReviews.length > 0 ? taskReviews[taskReviews.length - 1] : null
  const activeReview =
    [...taskReviews].reverse().find((r) => r.status === 'running' || r.status === 'blocked') ?? latestReview
  const reviewWaiting = activeReview
    ? (Object.values(attention).find((a) => a.conversationId === activeReview.conversation_id) ?? null)
    : null
  const cardLocks = locks.filter(
    (l) =>
      (conversationId !== null && l.holder_conversation_id === conversationId) ||
      taskReviews.some((r) => r.conversation_id === l.holder_conversation_id),
  )

  const isAttached = task.source === 'attached'
  const waiting = state.kind === 'approval' || state.kind === 'question' ? state.item : null
  const effectiveTab = activeReview ? activeTab : 'author'
  const shownConversationId = effectiveTab === 'review' && activeReview ? activeReview.conversation_id : conversationId
  const shownWaiting = effectiveTab === 'review' ? reviewWaiting : waiting
  const call = useWaitingCall(shownConversationId, shownWaiting)
  const branch = useWorktreeBranch(conversationId, task.worktree_path !== null || isAttached, state.kind)
  const openReview = usePlanReviewStore((s) => s.openReview)
  const busy = state.kind === 'working' || state.kind === 'approval' || state.kind === 'question'
  const toReview = task.stage === 'running'
  const toDone = task.stage === 'review' && task.worktree_path === null
  const asking = waiting !== null || reviewWaiting !== null
  const canRequestReview =
    conversationId !== null && (task.worktree_path !== null || (isAttached && task.worktree_removed_at === null))
  const showToReview = toReview && !busy && conversationId !== null && (expanded || state.kind === 'finished')
  const showToDone = toDone && !busy && conversationId !== null && (expanded || state.kind === 'finished')
  const showRemoveWorktree =
    task.worktree_path !== null &&
    !busy &&
    (expanded || state.kind === 'finished' || task.stage === 'done' || task.stage === 'review')
  const showDelete = task.worktree_path === null && (expanded || task.conversation_id === null)

  const startReview = async (kind: BoardReviewKind) => {
    setReviewBusy(true)
    try {
      await api.board.startTaskReview({
        task_id: task.id,
        kind,
        summary: t('board.review.defaultSummary'),
        focus_points: null,
        need_mutation_worktree: kind === 'final_gate',
      })
      setActiveTab('review')
      await reloadBoard()
    } catch (err) {
      onError(t('board.review.error', { error: String(err) }))
    } finally {
      setReviewBusy(false)
    }
  }

  const closeActiveReview = async () => {
    if (!activeReview) return
    setReviewBusy(true)
    try {
      await api.board.closeTaskReview({ review_id: activeReview.id })
      setActiveTab('author')
      await reloadBoard()
    } catch (err) {
      onError(t('board.review.error', { error: String(err) }))
    } finally {
      setReviewBusy(false)
    }
  }

  const move = async (stage: 'review' | 'done') => {
    try {
      const { tasks } = useBoardStore.getState()
      await api.board.updateTask({
        id: task.id,
        position: { stage, index: tasks.filter((c) => c.stage === stage).length },
      })
    } catch (err) {
      onError(t('board.error.move', { error: String(err) }))
    }
  }

  const removeWorktree = async () => {
    try {
      await api.board.deleteTaskWorktree({ id: task.id })
      await reloadBoard()
    } catch (err) {
      onError(t('board.error.removeWorktree', { error: String(err) }))
    }
  }

  const removeCard = async () => {
    if (
      !(await confirm({
        description: isAttached
          ? t('board.card.detachConfirm', { title: task.title })
          : t('board.card.deleteConfirm', { title: task.title }),
        confirmLabel: isAttached ? t('board.card.detach') : t('board.card.delete'),
        tone: isAttached ? 'default' : 'danger',
      }))
    ) {
      return
    }
    try {
      await api.board.deleteTask({ id: task.id })
      await settleAfterCardDeleted(isAttached ? null : task.conversation_id)
    } catch (err) {
      onError(t('board.error.delete', { error: String(err) }))
    }
  }

  return (
    <article
      role="listitem"
      data-slot="board-card"
      data-card-id={task.id}
      data-state={state.kind}
      data-asking={asking || undefined}
      data-focused={focused || undefined}
      className="m-board-card"
    >
      <RacButton
        aria-expanded={expanded}
        aria-label={
          expanded ? t('board.card.collapse', { title: task.title }) : t('board.card.expand', { title: task.title })
        }
        onPress={onToggle}
        className="m-board-card__header"
      >
        <span className="m-board-card__title-row">
          <span className="m-board-card__title">{task.title}</span>
          <ChevronDown aria-hidden className="m-board-card__chevron" />
        </span>
        {(task.agent_kind !== null ||
          isAttached ||
          branch.kind === 'read' ||
          activeReview !== null ||
          cardLocks.length > 0) && (
          <span className="m-board-card__meta">
            {task.agent_kind !== null && (
              <Badge size="sm">
                {task.agent_kind === 'acp'
                  ? task.acp_agent_id === 'antigravity'
                    ? 'Antigravity'
                    : task.acp_agent_id === 'claude_code'
                      ? 'Claude Code'
                      : t('board.agent.acp')
                  : t('board.agent.native')}
              </Badge>
            )}
            {isAttached && (
              <Badge size="sm" tone="neutral">
                {t('board.source.attached')}
              </Badge>
            )}
            {activeReview !== null && (
              <Badge size="sm" tone={reviewBadgeTone(activeReview.status)} hasDot={activeReview.status === 'running'}>
                {`${t(`board.review.kind.${activeReview.kind}`, { generation: activeReview.generation })} · ${t(`board.review.status.${activeReview.status}`)}`}
              </Badge>
            )}
            {cardLocks.map((lock) => (
              <Badge key={`${lock.project_id}:${lock.name}`} size="sm" tone="warning">
                {t('board.locks.badge', { name: lock.name })}
              </Badge>
            ))}
            {branch.kind === 'read' && (
              <span className="m-board-card__branch">
                <GitBranch aria-hidden className="m-board-card__branch-icon" />
                {branch.name !== null ? (
                  <span className="m-board-card__branch-name">{branch.name}</span>
                ) : (
                  <span className="m-board-card__branch-detached">{t('board.branch.detached')}</span>
                )}
              </span>
            )}
          </span>
        )}
      </RacButton>

      <div className="m-board-card__body">
        <StatusLine state={state} />
        {task.worktree_removed_at !== null && (
          <span className="m-board-card__note">{t('board.card.worktreeRemoved')}</span>
        )}

        {waiting && !expanded && <InlineDecision item={waiting} onOpen={onToggle} />}

        {expanded && (
          <div data-slot="board-card-detail" className="m-board-card__detail">
            {activeReview !== null && (
              <SegmentedControl
                size="sm"
                aria-label={t('board.card.details')}
                selectedKey={effectiveTab}
                onSelectionChange={(key) => setActiveTab(key === 'review' ? 'review' : 'author')}
              >
                <Segment id="author">{t('board.review.tabAuthor')}</Segment>
                <Segment id="review">
                  {t(`board.review.kind.${activeReview.kind}`, { generation: activeReview.generation })}
                </Segment>
              </SegmentedControl>
            )}
            {effectiveTab === 'review' && activeReview?.summary && (
              <p className="m-board-card__review-summary">{activeReview.summary}</p>
            )}
            {shownWaiting?.kind === 'plan_review' && (
              <Button size="sm" onPress={() => openReview(shownWaiting.reviewId)}>
                {t('chat.plan.reviewReady')}
              </Button>
            )}
            {shownWaiting && shownWaiting.kind !== 'plan_review' && shownConversationId !== null && (
              <TranscriptConversationProvider value={shownConversationId}>
                {call ? (
                  <ToolCallBlock data={call} />
                ) : (
                  <span className="m-board-card__note">{t('board.card.notLoaded')}</span>
                )}
              </TranscriptConversationProvider>
            )}
            <div className="m-board-card__review-actions">
              {shownConversationId !== null && (
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<Message />}
                  onPress={() => onOpenConversation(shownConversationId)}
                >
                  {effectiveTab === 'review' ? t('board.review.openConversation') : t('board.card.openConversation')}
                </Button>
              )}
              {canRequestReview && (
                <>
                  <Button
                    size="sm"
                    variant="secondary"
                    isDisabled={reviewBusy}
                    onPress={() => void startReview('pair')}
                  >
                    {t('board.review.requestPair')}
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    isDisabled={reviewBusy}
                    onPress={() => void startReview('final_gate')}
                  >
                    {t('board.review.requestFinalGate')}
                  </Button>
                  {activeReview && (activeReview.status === 'running' || activeReview.status === 'blocked') && (
                    <Button size="sm" variant="ghost" isDisabled={reviewBusy} onPress={() => void closeActiveReview()}>
                      {t('board.review.closeTrack')}
                    </Button>
                  )}
                </>
              )}
            </div>
          </div>
        )}

        {(showToReview || showToDone || showRemoveWorktree || showDelete) && (
          <div className="m-board-card__actions">
            {showToReview && (
              <Button size="sm" variant="secondary" iconRight={<ArrowRight />} onPress={() => void move('review')}>
                {t('board.card.toReview')}
              </Button>
            )}
            {showToDone && (
              <Button size="sm" variant="secondary" iconRight={<ArrowRight />} onPress={() => void move('done')}>
                {t('board.card.toDone')}
              </Button>
            )}
            {showRemoveWorktree && (
              <Button size="sm" variant="secondary" onPress={() => void removeWorktree()}>
                {t('board.card.removeWorktree')}
              </Button>
            )}
            {showDelete && (
              <Button size="sm" variant="secondary" onPress={() => void removeCard()}>
                {isAttached ? t('board.card.detach') : t('board.card.delete')}
              </Button>
            )}
          </div>
        )}

        {task.stage !== 'done' &&
          task.worktree_removed_at === null &&
          (conversationId === null ? (
            <StartComposer task={task} onError={onError} />
          ) : (
            <ConversationComposer task={task} conversationId={conversationId} state={state} onError={onError} />
          ))}
      </div>
    </article>
  )
}
