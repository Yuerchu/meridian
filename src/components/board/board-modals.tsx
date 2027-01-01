// Centered modals for temporarily inspecting a conversation or reviewing a
// plan right over the Kanban board, without navigating away from the board.
import './board-modals.css'
import { lazy, Suspense, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { SquareArrowUpRight } from '@keyline-icons/react/two-tone'

import { ChatTranscript } from '@/components/chat/chat-transcript'
import { SubAgentSheetProvider } from '@/components/chat/sub-agent-sheet'
import { requestLeavePlanReview } from '@/components/plan-review/navigation'
import { ErrorAlert } from '@/components/ui/error-alert'
import { Button } from '@/components/yuerchu-ui/components/button/button'
import { Dialog } from '@/components/yuerchu-ui/components/dialog/dialog'
import { Skeleton } from '@/components/yuerchu-ui/components/skeleton/skeleton'
import { useTurns } from '@/hooks/use-turns'
import { titleIfTruncated } from '@/lib/truncation'
import { useConversationStore } from '@/stores/conversation-store'
import type { MessageViewModel } from '@/types'

const PlanReviewPage = lazy(() =>
  import('@/components/plan-review/plan-review-page').then((m) => ({ default: m.PlanReviewPage })),
)

const NO_MESSAGES: MessageViewModel[] = []

export interface BoardConversationDialogProps {
  title: string
  subtitle?: string | null
  conversationId: string
  onOpenInMain: (conversationId: string) => void
  onClose: () => void
}

export function BoardConversationDialog({
  title,
  subtitle,
  conversationId,
  onOpenInMain,
  onClose,
}: BoardConversationDialogProps) {
  const { t } = useTranslation()
  const ensureSession = useConversationStore((s) => s.ensureSession)
  const watchSession = useConversationStore((s) => s.watchSession)
  const loadMessages = useConversationStore((s) => s.loadMessages)
  const session = useConversationStore((s) => s.sessions[conversationId])
  const [load, setLoad] = useState<'loading' | 'loaded' | 'failed'>('loading')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => watchSession(conversationId), [conversationId, watchSession])

  useEffect(() => {
    let cancelled = false
    setLoad('loading')
    ensureSession(conversationId)
    void loadMessages(conversationId).then(
      (ok) => {
        if (!cancelled) setLoad(ok ? 'loaded' : 'failed')
      },
      () => {
        if (!cancelled) setLoad('failed')
      },
    )
    return () => {
      cancelled = true
    }
  }, [conversationId, ensureSession, loadMessages, attempt])

  const messages = session?.messages ?? NO_MESSAGES
  const streaming = session?.streaming ?? false
  const turns = useTurns(messages, streaming, session?.turns, session?.liveTriggers)
  const ready = load === 'loaded' || messages.length > 0
  const failed = load === 'failed'

  return (
    <Dialog
      isOpen
      size="xl"
      bodyPadding="none"
      className="m-board-modal"
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      heading={
        <span className="m-board-modal__title" onPointerEnter={titleIfTruncated}>
          {title}
        </span>
      }
      description={subtitle ? <span className="m-board-modal__subtitle">{subtitle}</span> : undefined}
      headerActions={
        <Button
          size="sm"
          variant="secondary"
          icon={<SquareArrowUpRight />}
          onPress={() => {
            onClose()
            onOpenInMain(conversationId)
          }}
        >
          {t('board.conversationModal.openInMain')}
        </Button>
      }
    >
      <SubAgentSheetProvider>
        <div data-slot="board-conversation-modal" className="m-board-modal__transcript">
          {failed && (
            <ErrorAlert
              className="m-board-modal__error"
              title={t('chat.subAgent.loadFailed')}
              message={session?.loadError ?? t('chat.subAgent.loadFailed')}
              onRetry={() => setAttempt((n) => n + 1)}
            />
          )}
          {ready ? (
            <ChatTranscript
              turns={turns}
              conversationId={conversationId}
              streaming={streaming}
              scrollToBottomLabel={t('chat.scrollToBottom')}
              emptyState={
                turns.length === 0 && messages.length === 0 && !streaming && !failed ? (
                  <p className="m-board-modal__empty">{t('chat.tool.panel.processEmpty')}</p>
                ) : undefined
              }
            />
          ) : failed ? null : (
            <div
              role="status"
              aria-busy="true"
              aria-label={t('chat.tool.panel.processLoading')}
              className="m-board-modal__loading"
            >
              <div className="m-board-modal__outgoing-placeholder">
                <Skeleton shape="rect" width="100%" height="2.5rem" />
              </div>
              <Skeleton shape="rect" width="100%" height="6rem" />
              <Skeleton shape="rect" width="83.33%" height="4rem" />
            </div>
          )}
        </div>
      </SubAgentSheetProvider>
    </Dialog>
  )
}

export interface BoardPlanReviewDialogProps {
  taskTitle: string
  reviewId: string
  onClose: () => void
}

export function BoardPlanReviewDialog({ taskTitle, reviewId, onClose }: BoardPlanReviewDialogProps) {
  const { t } = useTranslation()

  const handleClose = () => {
    void requestLeavePlanReview().then((allowed) => {
      if (allowed) onClose()
    })
  }

  return (
    <Dialog
      isOpen
      size="xl"
      bodyPadding="none"
      className="m-board-modal"
      onOpenChange={(open) => {
        if (!open) handleClose()
      }}
      heading={t('board.planReviewModal.heading', { title: taskTitle })}
    >
      <div data-slot="board-plan-review-modal" className="m-board-modal__plan-review">
        <Suspense
          fallback={
            <div role="status" aria-busy="true" className="m-board-modal__loading">
              <Skeleton shape="rect" width="100%" height="3rem" />
              <Skeleton shape="rect" width="100%" height="12rem" />
            </div>
          }
        >
          <PlanReviewPage key={reviewId} reviewId={reviewId} onClose={handleClose} hideCloseButton />
        </Suspense>
      </div>
    </Dialog>
  )
}
