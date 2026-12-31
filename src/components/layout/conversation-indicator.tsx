import './conversation-indicator.css'
import { useTranslation } from 'react-i18next'
import { useConversationStore } from '@/stores/conversation-store'

/**
 * A dot on a conversation the reader is not currently looking at.
 *
 * Shared by the desktop sidebar and the mobile list: the precedence below is a
 * product rule, and two copies of it would drift.
 *
 * The waiting case is read off the top-level queue rather than the session,
 * because the session is the half that cannot see it. A conversation nobody has
 * opened has no session at all — so for the whole set of conversations this dot
 * matters most for, the old read was against an object that did not exist and
 * the dot never lit. Background commands are the same: `backgroundRunning`
 * sits beside the queue for the same reason. The other two states are
 * genuinely per-session: a conversation with no session is not streaming and
 * has nothing unseen.
 */
export function ConversationIndicator({
  conversationId,
  activeId,
  visibleIds,
  transcriptInert = false,
}: {
  conversationId: string
  activeId: string | null
  visibleIds?: ReadonlySet<string>
  transcriptInert?: boolean
}) {
  const { t } = useTranslation()
  const waiting = useConversationStore((s) =>
    Object.values(s.attention).some((a) => a.conversationId === conversationId),
  )
  const streaming = useConversationStore((s) => s.sessions[conversationId]?.streaming ?? false)
  const fulfilledUnseen = useConversationStore((s) => s.sessions[conversationId]?.fulfilledUnseen ?? false)
  const running = useConversationStore((s) => s.backgroundRunning[conversationId] ?? 0)
  if ((conversationId === activeId || visibleIds?.has(conversationId)) && !transcriptInert) return null

  if (waiting) {
    return (
      <span data-slot="conversation-indicator" className="m-conv-indicator">
        <span
          data-slot="conversation-indicator-dot"
          aria-hidden
          className="m-conv-indicator__dot"
          data-tone="waiting"
        />
        <span data-slot="conversation-indicator-label" className="m-conv-indicator__label">
          {t('sidebar.status.waiting')}
        </span>
      </span>
    )
  }
  if (streaming) {
    return (
      <span data-slot="conversation-indicator" className="m-conv-indicator">
        <span
          data-slot="conversation-indicator-dot"
          aria-hidden
          className="m-conv-indicator__dot"
          data-tone="streaming"
        />
        <span data-slot="conversation-indicator-label" className="m-conv-indicator__label">
          {t('sidebar.status.streaming')}
        </span>
      </span>
    )
  }
  if (running > 0) {
    return (
      <span data-slot="conversation-indicator" className="m-conv-indicator">
        <span data-slot="conversation-indicator-ring" aria-hidden className="m-conv-indicator__ring" />
        <span data-slot="conversation-indicator-label" className="m-conv-indicator__label">
          {t('sidebar.status.background', { count: running })}
        </span>
      </span>
    )
  }
  if (fulfilledUnseen) {
    return (
      <span data-slot="conversation-indicator" className="m-conv-indicator">
        <span data-slot="conversation-indicator-dot" aria-hidden className="m-conv-indicator__dot" data-tone="unseen" />
        <span data-slot="conversation-indicator-label" className="m-conv-indicator__label">
          {t('sidebar.status.unseen')}
        </span>
      </span>
    )
  }
  return null
}
