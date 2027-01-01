// The agent board: every task a card, every started card one conversation in
// one worktree. Three decisions shape the page.
// - A column is a stage a person chose; what the agent is doing is a mark on
//   the card. A card that starts asking does not change places — the strip is
//   what is sorted, oldest question first.
// - Everything is answered in place: a card opens where it stands, several at
//   once, and nothing on the page becomes inert while one is.
// - Focus: only the open columns are full width; the others fold to rails
//   that peek on hover without moving anything, and open on a press.
import './board-page.css'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronLeft, Plus } from '@keyline-icons/react/two-tone'

import { api } from '@/api'
import { Badge } from '@/components/yuerchu-ui/components/badge/badge'
import { Button } from '@/components/yuerchu-ui/components/button/button'
import { useConfirm } from '@/hooks/use-confirm'
import { useHotkey } from '@/hooks/use-hotkey'
import { useBoardStore } from '@/stores/board-store'
import { useConversationStore, type AttentionItem } from '@/stores/conversation-store'
import type { AcpAgentInfoResponse, BoardStage, BoardTaskInfoResponse } from '@/types'
import { AgentCard } from './agent-card'
import { agentStateOf, askedAtOf, needsPerson, type AgentState } from './agent-state'
import { BoardApprovalDialog } from './board-approval'
import { BoardConversationDialog, BoardPlanReviewDialog } from './board-modals'
import { BoardReviewSettings } from './board-review-settings'
import { DraftCard } from './draft-card'
import { FoldedColumn } from './folded-column'
import { Masonry } from './masonry'

const STAGES: BoardStage[] = ['backlog', 'running', 'review', 'done']

/** In px: below this a lane is not opened (a card's composer needs the room). */
const MIN_LANE_WIDTH = 304

interface Card {
  task: BoardTaskInfoResponse
  state: AgentState
  attention: AttentionItem[]
}

export function BoardPage({ onOpenConversation }: { onOpenConversation: (conversationId: string) => void }) {
  const { t } = useTranslation()
  const tasks = useBoardStore((s) => s.tasks)
  const reviews = useBoardStore((s) => s.reviews)
  const locks = useBoardStore((s) => s.locks)
  const loadError = useBoardStore((s) => s.error)
  const openColumns = useBoardStore((s) => s.openColumns)
  const setColumnOpen = useBoardStore((s) => s.setColumnOpen)
  const setOpenColumns = useBoardStore((s) => s.setOpenColumns)
  const focused = useBoardStore((s) => s.focused)
  const setFocused = useBoardStore((s) => s.setFocused)
  // Subscribe only to turn/streaming transitions for board tasks (and active
  // review threads), never the entire `sessions` map — streaming text chunks
  // in any conversation must not re-render the whole board.
  const boardSessionSig = useConversationStore((s) => {
    let sig = ''
    for (const task of tasks) {
      const id = task.conversation_id
      if (!id) continue
      const sess = s.sessions[id]
      if (!sess) continue
      const last = sess.turns.length > 0 ? sess.turns[sess.turns.length - 1] : undefined
      sig += `${id}:${sess.streaming ? 1 : 0}:${last?.id ?? ''}:${last?.status ?? ''}:${last?.ended_at ?? ''};`
    }
    for (const rev of reviews) {
      if (rev.status !== 'running' && rev.status !== 'blocked') continue
      const sess = s.sessions[rev.conversation_id]
      if (!sess) continue
      const last = sess.turns.length > 0 ? sess.turns[sess.turns.length - 1] : undefined
      sig += `r:${rev.conversation_id}:${sess.streaming ? 1 : 0}:${last?.id ?? ''}:${last?.status ?? ''};`
    }
    return sig
  })
  const attention = useConversationStore((s) => s.attention)
  const watchSession = useConversationStore((s) => s.watchSession)
  const [draft, setDraft] = useState<BoardStage | null>(null)
  const [showSettings, setShowSettings] = useState(false)
  const [acpAgents, setAcpAgents] = useState<AcpAgentInfoResponse[]>([])
  const [inspectedApproval, setInspectedApproval] = useState<{
    taskTitle: string
    conversationId: string
    approvalId: string
  } | null>(null)
  const [previewConversation, setPreviewConversation] = useState<{
    title: string
    subtitle?: string | null
    conversationId: string
  } | null>(null)
  const [inspectedPlanReview, setInspectedPlanReview] = useState<{
    taskTitle: string
    reviewId: string
  } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const boardRef = useRef<HTMLDivElement>(null)
  const { confirm, confirmDialog } = useConfirm()

  useEffect(() => {
    void useBoardStore.getState().load()
  }, [])

  useEffect(() => {
    let cancelled = false
    api.acp
      .listAgents()
      .then((list) => {
        if (!cancelled) setAcpAgents(list)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])

  const acpAgentById = useMemo(() => new Map(acpAgents.map((a) => [a.id, a])), [acpAgents])

  // Keep conversations (and active review sub-agent threads) in open columns
  // watched so LRU eviction does not drop visible cards and approvals resolve
  // without stalling on "still loading".
  useEffect(() => {
    const openSet = new Set(openColumns)
    const openTaskIds = new Set<string>()
    const releases: Array<() => void> = []
    for (const task of tasks) {
      if (!openSet.has(task.stage)) continue
      openTaskIds.add(task.id)
      if (task.conversation_id !== null) {
        releases.push(watchSession(task.conversation_id))
      }
    }
    for (const rev of reviews) {
      if (!openTaskIds.has(rev.task_id)) continue
      if (rev.status === 'running' || rev.status === 'blocked') {
        releases.push(watchSession(rev.conversation_id))
      }
    }
    return () => {
      for (const release of releases) release()
    }
  }, [tasks, reviews, openColumns, watchSession])

  const cards: Card[] = useMemo(() => {
    void boardSessionSig
    const sessions = useConversationStore.getState().sessions
    const byConversation = new Map<string, AttentionItem[]>()
    for (const item of Object.values(attention)) {
      const list = byConversation.get(item.conversationId) ?? []
      list.push(item)
      byConversation.set(item.conversationId, list)
    }
    return tasks.map((task) => {
      const cardAttention: AttentionItem[] = [
        ...(task.conversation_id === null ? [] : (byConversation.get(task.conversation_id) ?? [])),
        ...reviews
          .filter((r) => r.task_id === task.id && (r.status === 'running' || r.status === 'blocked'))
          .flatMap((r) => byConversation.get(r.conversation_id) ?? []),
      ]
      return {
        task,
        attention: cardAttention,
        state: agentStateOf(
          t,
          task,
          task.conversation_id === null ? undefined : sessions[task.conversation_id],
          cardAttention,
        ),
      }
    })
  }, [tasks, reviews, boardSessionSig, attention, t])

  const waiting = useMemo(
    () => cards.filter((c) => needsPerson(c.state)).sort((a, b) => askedAtOf(a.state) - askedAtOf(b.state)),
    [cards],
  )

  const reveal = (card: Card) => {
    setColumnOpen(card.task.stage, true)
    setFocused(card.task.id)
    requestAnimationFrame(() => {
      boardRef.current
        ?.querySelector(`[data-card-id="${card.task.id}"]`)
        ?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' })
    })
  }

  // PageDown / PageUp walk the strip, oldest first. Bound only while something
  // waits, so with nothing to walk they scroll as usual; inside a text field
  // they are the field's (`useHotkey`'s default).
  const step = (delta: number) => {
    const at = waiting.findIndex((c) => c.task.id === focused)
    reveal(waiting[(at + delta + waiting.length) % waiting.length])
  }
  useHotkey('pagedown', () => step(1), { enabled: waiting.length > 0 })
  useHotkey('pageup', () => step(-1), { enabled: waiting.length > 0 })

  const allOpen = openColumns.length === STAGES.length
  const firstOpen = STAGES.findIndex((s) => openColumns.includes(s))

  return (
    <div data-slot="board-page" className="m-board-page">
      <header className="m-board-page__header">
        <div className="m-board-page__heading">
          <h1 className="m-board-page__title">{t('board.title')}</h1>
          <p className="m-board-page__hint">{t('board.hint')}</p>
        </div>
        <div className="m-board-page__toggle">
          <Button
            size="sm"
            variant={showSettings ? 'primary' : 'secondary'}
            onPress={() => setShowSettings((prev) => !prev)}
          >
            {t('board.review.settingsButton')}
          </Button>
          <Button size="sm" variant="secondary" onPress={() => setOpenColumns(allOpen ? ['running'] : STAGES)}>
            {allOpen ? t('board.onlyRunning') : t('board.openAll')}
          </Button>
        </div>
      </header>

      {showSettings && <BoardReviewSettings onClose={() => setShowSettings(false)} onError={setError} />}

      {(error ?? loadError) && (
        <p role="alert" className="m-board-page__error">
          {error ?? t('board.error.load', { error: loadError })}
        </p>
      )}

      {locks.length > 0 && (
        <section aria-label={t('board.locks.label')} className="m-board-page__strip">
          <span className="m-board-page__strip-count">{t('board.locks.label')}</span>
          {locks.map((lock) => (
            <span key={`${lock.project_id}:${lock.name}`} className="m-board-page__strip-item">
              <Button
                size="sm"
                variant="secondary"
                aria-label={t('board.locks.release', { name: lock.name })}
                onPress={() => {
                  void api.board
                    .deleteLock({ project_id: lock.project_id, name: lock.name })
                    .then(() => useBoardStore.getState().load())
                    .catch((err) => setError(String(err)))
                }}
              >
                {t('board.locks.badge', { name: lock.name })}
              </Button>
            </span>
          ))}
        </section>
      )}

      <section
        aria-label={t('board.strip.label')}
        data-has-waiting={waiting.length > 0 || undefined}
        className="m-board-page__strip"
      >
        <span className="m-board-page__strip-count">{t('board.strip.count', { count: waiting.length })}</span>
        {waiting.length === 0 && <span className="m-board-page__strip-empty">{t('board.strip.empty')}</span>}
        {waiting.map((card) => (
          <span key={card.task.id} className="m-board-page__strip-item">
            <Button size="sm" variant="secondary" onPress={() => reveal(card)}>
              <span className="m-board-page__strip-label">
                <span className="m-board-page__strip-title">{card.task.title}</span>
                <span className="m-board-page__strip-state">{t(`board.state.${card.state.kind}`)}</span>
              </span>
            </Button>
          </span>
        ))}
      </section>

      <div ref={boardRef} className="m-board-page__board">
        <div role="region" aria-label={t('board.title')} data-slot="board-columns" className="m-board-columns">
          {STAGES.map((stage, index) => {
            const title = t(`board.columns.${stage}`)
            const column = cards.filter((c) => c.task.stage === stage)
            const pending = column.filter((c) => needsPerson(c.state)).length
            if (!openColumns.includes(stage)) {
              return (
                <FoldedColumn
                  key={stage}
                  title={title}
                  cards={column.map((c) => ({ ...c, waiting: needsPerson(c.state) }))}
                  side={index < firstOpen ? 'start' : 'end'}
                  onOpen={() => setColumnOpen(stage, true)}
                />
              )
            }
            const items: (Card | 'draft')[] = draft === stage ? [...column, 'draft'] : column
            return (
              <section
                key={stage}
                data-slot="board-column"
                data-stage={stage}
                aria-label={title}
                className="m-board-column"
              >
                <div className="m-board-column__header">
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<ChevronLeft />}
                    aria-label={t('board.column.fold', { title })}
                    onPress={() => setColumnOpen(stage, false)}
                  />
                  <h2 className="m-board-column__title">{title}</h2>
                  {pending > 0 && (
                    <Badge size="sm" tone="warning">
                      {t('board.column.waiting', { count: pending })}
                    </Badge>
                  )}
                  <span className="m-board-column__count">{column.length}</span>
                  {stage === 'backlog' && (
                    <Button
                      size="sm"
                      variant="ghost"
                      icon={<Plus />}
                      aria-label={t('board.column.add', { title })}
                      onPress={() => setDraft(stage)}
                    />
                  )}
                </div>
                <div className="m-board-column__body">
                  <Masonry
                    items={items}
                    minLaneWidth={MIN_LANE_WIDTH}
                    label={title}
                    empty={t('board.column.empty')}
                    render={(item) =>
                      item === 'draft' ? (
                        <DraftCard key="draft" stage={stage} onDone={() => setDraft(null)} onError={setError} />
                      ) : (
                        <AgentCard
                          key={item.task.id}
                          task={item.task}
                          acpAgent={item.task.acp_agent_id ? acpAgentById.get(item.task.acp_agent_id) : undefined}
                          cardAttention={item.attention}
                          selected={focused === item.task.id}
                          onSelect={() => setFocused(focused === item.task.id ? null : item.task.id)}
                          onDeselect={() => setFocused(null)}
                          onInspectApproval={(conversationId, approvalId) =>
                            setInspectedApproval({
                              taskTitle: item.task.title,
                              conversationId,
                              approvalId,
                            })
                          }
                          onInspectPlanReview={(reviewId) =>
                            setInspectedPlanReview({
                              taskTitle: item.task.title,
                              reviewId,
                            })
                          }
                          onOpenConversation={(conversationId, subtitle) =>
                            setPreviewConversation({
                              title: item.task.title,
                              subtitle,
                              conversationId,
                            })
                          }
                          onError={setError}
                          confirm={confirm}
                        />
                      )
                    }
                  />
                </div>
              </section>
            )
          })}
        </div>
      </div>
      {inspectedApproval && (
        <BoardApprovalDialog
          taskTitle={inspectedApproval.taskTitle}
          conversationId={inspectedApproval.conversationId}
          approvalId={inspectedApproval.approvalId}
          onClose={() => setInspectedApproval(null)}
        />
      )}
      {previewConversation && (
        <BoardConversationDialog
          title={previewConversation.title}
          subtitle={previewConversation.subtitle}
          conversationId={previewConversation.conversationId}
          onOpenInMain={onOpenConversation}
          onClose={() => setPreviewConversation(null)}
        />
      )}
      {inspectedPlanReview && (
        <BoardPlanReviewDialog
          taskTitle={inspectedPlanReview.taskTitle}
          reviewId={inspectedPlanReview.reviewId}
          onClose={() => setInspectedPlanReview(null)}
        />
      )}
      {confirmDialog}
    </div>
  )
}
