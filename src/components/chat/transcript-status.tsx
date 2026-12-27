import './transcript-status.css'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useFormatDuration } from '@/components/yuerchu-ui/lib/format'
import { MessageScrollerItem } from '@/components/ui/message-scroller'
import { Bubble, BubbleContent } from '@/components/yuerchu-ui/components/chat-bubble/chat-bubble'
import { ErrorAlert } from '@/components/ui/error-alert'
import { AcpNoticeBubble } from './acp-notice-bubble'
import type { AcpSessionNoticeInfoResponse } from '@/types'

function CompactingStatus() {
  const { t } = useTranslation()
  const { formatDuration } = useFormatDuration()
  const [elapsed, setElapsed] = useState(0)
  const startRef = useRef<number | null>(null)

  useEffect(() => {
    startRef.current = Date.now()
    const tick = () => setElapsed(Math.floor((Date.now() - startRef.current!) / 1000))
    tick()
    const id = setInterval(tick, 1000)
    return () => clearInterval(id)
  }, [])

  const label =
    elapsed >= 1 ? t('chat.compact.inProgressFor', { time: formatDuration(elapsed) }) : t('chat.compact.inProgress')

  return <span className="m-transcript-status__compacting-label">{label}</span>
}

/**
 * The rows that sit under the last turn: a compaction in progress, the error
 * the turn that just failed left behind, and a hosted session's incidents
 * that belong to no turn on this path.
 *
 * Every failure here is the registry's `Alert` carrying the backend's own
 * words, and none of them clears itself: each stays until a retry succeeds,
 * the reader dismisses it, or a new turn begins.
 */
export function TranscriptStatus({
  compacting,
  error,
  onDismissError,
  clipboardError = null,
  onDismissClipboardError,
  loadError = null,
  onRetryLoad,
  todosError = null,
  onRetryTodos,
  redactionNotice,
  notices = [],
  retryText = null,
}: {
  compacting: boolean
  /** Something the reader did failed. Dismissable; nothing else clears it but
   *  the next turn. */
  error: string | null
  onDismissError?: () => void
  /** A copy from a message's menu that the clipboard refused; its own row so
   *  it never takes `error`'s place. */
  clipboardError?: string | null
  onDismissClipboardError?: () => void
  /** The transcript could not be read; retried by reading it again. */
  loadError?: string | null
  onRetryLoad?: () => void
  /** The checklist could not be read. */
  todosError?: string | null
  onRetryTodos?: () => void
  redactionNotice: { redactedCount: number; rules: string[] } | null
  /** Session-scoped incidents, and ones whose turn is not on this path. */
  notices?: readonly AcpSessionNoticeInfoResponse[]
  /** The last question on the path, for a notice that offers a retry. */
  retryText?: string | null
}) {
  const { t } = useTranslation()

  return (
    <>
      {notices.map((notice) => (
        <MessageScrollerItem key={notice.id} messageId={`__acp_notice:${notice.id}`}>
          <div data-slot="acp-notice-row" className="m-transcript-status__notice-row">
            <AcpNoticeBubble notice={notice} retryText={retryText} />
          </div>
        </MessageScrollerItem>
      ))}
      {redactionNotice && (
        <MessageScrollerItem messageId="__redaction_notice">
          <Bubble variant="muted">
            <BubbleContent className="m-transcript-status__redaction">
              {t('chat.redaction.notice', { count: redactionNotice.redactedCount })}
            </BubbleContent>
          </Bubble>
        </MessageScrollerItem>
      )}
      {compacting && (
        <MessageScrollerItem messageId="__compacting">
          <div
            data-slot="compacting-status"
            role="status"
            aria-label={t('chat.compact.inProgress')}
            className="m-transcript-status__compacting"
          >
            <CompactingStatus />
          </div>
        </MessageScrollerItem>
      )}
      {/* After the turns, not before them: the error belongs to the turn that
          just failed, and the user is already at the bottom when it arrives.
          Deliberately not a scrollAnchor — an anchor aligns its item to the
          top of the viewport, which is what put the error out of sight in the
          first place. */}
      {loadError && (
        <MessageScrollerItem messageId="__load_error">
          <ErrorAlert
            data-slot="transcript-load-error"
            title={t('chat.error.loadTitle')}
            message={loadError}
            onRetry={onRetryLoad}
          />
        </MessageScrollerItem>
      )}
      {todosError && (
        <MessageScrollerItem messageId="__todos_error">
          <ErrorAlert
            data-slot="transcript-todos-error"
            title={t('chat.error.todosTitle')}
            message={todosError}
            onRetry={onRetryTodos}
          />
        </MessageScrollerItem>
      )}
      {error && (
        <MessageScrollerItem messageId="__error">
          <ErrorAlert data-slot="transcript-error" message={error} onDismiss={onDismissError} />
        </MessageScrollerItem>
      )}
      {clipboardError && (
        <MessageScrollerItem messageId="__clipboard_error">
          <ErrorAlert
            data-slot="transcript-clipboard-error"
            message={clipboardError}
            onDismiss={onDismissClipboardError}
          />
        </MessageScrollerItem>
      )}
    </>
  )
}
