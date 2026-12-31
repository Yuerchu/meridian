import './chat-transcript.css'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { TranscriptConversationProvider } from '@/hooks/use-transcript-conversation'
import { BACKGROUND_RENDER_INTERVAL_MS, MIN_RENDER_INTERVAL_MS, RevealHostContext } from '@/hooks/use-revealed-text'
import { useTranslation } from 'react-i18next'
import { LazyMotion, domAnimation } from 'motion/react'
import * as m from 'motion/react-m'
import { Tooltip, TooltipTrigger } from '@/components/yuerchu-ui/components/tooltip/tooltip'
import { Button } from '@/components/yuerchu-ui/components/button/button'

import { useImeBottom } from '@/hooks/use-android-insets'
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
  useMessageScroller,
} from '@/components/ui/message-scroller'
import { TurnItem } from './turn-item'
import { TurnOutline } from './turn-outline'
import { FilePreviewProvider } from './file-preview'
import type { SenderNames } from '@/hooks/use-sender-names'
import { answerAnchorId, questionPositionOf, turnEndedAt, type Turn } from '@/lib/turns'
import type { AcpSessionNoticeInfoResponse, MessageRating } from '@/types'
import { targetApprovalTurnId } from '@/hooks/use-transcript-hotkeys'
import { onPendingReveal } from '@/lib/pending-reveal'

const TRANSCRIPT_WINDOW_TURNS = 40

// `m.create`, not `motion.create`: the full `motion` proxy drags every DOM
// feature into the bundle. The reveal below only tweens opacity and y, which
// `domAnimation` covers -- no layout projection, drag or gestures here.
const MotionMessageScrollerItem = m.create(MessageScrollerItem)

function ImeScrollSync() {
  const ime = useImeBottom()
  const { isFollowing, scrollToEnd } = useMessageScroller()
  useEffect(() => {
    // Resizing the viewport for the keyboard should keep a live transcript at
    // its edge, but opening a form or the composer while reading history is not
    // permission to discard the reader's position.
    if (ime > 0 && isFollowing()) scrollToEnd()
  }, [ime, isFollowing, scrollToEnd])
  return null
}

/**
 * Answers the header inbox's "go to the card" for this conversation.
 *
 * The turn holding the question the approve/deny chords would answer is
 * scrolled to its end, which is where a turn stopped on a question has its
 * card. With no such turn — a plan review, whose card is not a tool call —
 * the live edge is where the waiting is, so that is where it goes.
 */
function PendingReveal({ conversationId, turns }: { conversationId: string; turns: Turn[] }) {
  const { scrollToEnd, scrollToMessage } = useMessageScroller()
  const turnsRef = useRef(turns)
  useLayoutEffect(() => {
    turnsRef.current = turns
  }, [turns])
  useEffect(
    () =>
      onPendingReveal((id) => {
        if (id !== conversationId) return
        const turnId = targetApprovalTurnId(turnsRef.current)
        if (turnId === null || !scrollToMessage(turnId, { align: 'end' })) scrollToEnd()
      }),
    [conversationId, scrollToEnd, scrollToMessage],
  )
  return null
}

/**
 * When a turn stops streaming, put the reader back at the top of the answer.
 *
 * Following the live edge is right while the answer is being written and wrong
 * the moment it stops: the reader was carried along at the model's pace, not
 * their own, and is left staring at the last line of something they have not
 * read. Only for a reader who was actually following — anyone who scrolled away
 * chose where to be, and the end of a turn is no reason to overrule that.
 *
 * `onlyWhenAbove` keeps a short answer still: there is nothing to go back to
 * when the whole thing is already on screen.
 */
function AnswerSettle({ streaming, anchorId }: { streaming: boolean; anchorId: string | null }) {
  const { isFollowing, scrollToMessage } = useMessageScroller()
  const wasStreaming = useRef(streaming)

  useEffect(() => {
    const justFinished = wasStreaming.current && !streaming
    wasStreaming.current = streaming
    if (!justFinished || !anchorId || !isFollowing()) return
    // Run now rather than a frame later. The reload that follows a turn lands
    // asynchronously and re-keys this row, which would re-run this effect and
    // cancel a deferred scroll before it ever happened.
    scrollToMessage(anchorId, { align: 'start', onlyWhenAbove: true })
  }, [streaming, anchorId, isFollowing, scrollToMessage])

  return null
}

export interface ChatTranscriptProps {
  turns: Turn[]
  conversationId: string
  streaming: boolean
  onDelete?: (id: string) => void
  onRegenerate?: (id: string) => void
  /** Ask again from where the conversation stands, without a new message:
   *  what a failed last turn offers instead of forking it. */
  onContinue?: () => void
  onEdit?: (id: string, content: string) => void
  onRate?: (id: string, rating: MessageRating | null) => void
  isChannel?: boolean
  /** A hosted Claude Code session: the assistant answering is not this app's. */
  isHosted?: boolean
  /** Nicknames for the ids on user rows. Only a group has more than one. */
  senderNames?: SenderNames
  assistantAvatar?: string | null
  /** A hosted session's incidents, keyed by the turn they were filed against.
   *  Ones filed against no turn are the chat view's to draw, after the turns. */
  noticesByTurn?: ReadonlyMap<string, readonly AcpSessionNoticeInfoResponse[]>
  /** Rows above the turns — the compacted region and its boundary marker. */
  leading?: React.ReactNode
  /** Rows below the turns — the compaction spinner and the turn's error. */
  trailing?: React.ReactNode
  /** Shown instead of the transcript when there is nothing in it yet. */
  emptyState?: React.ReactNode
  scrollToBottomLabel?: string
  /** Relax live reveal cadence when this transcript is an unfocused split pane. */
  throttleReveal?: boolean
}

type TranscriptTurnsProps = Omit<
  ChatTranscriptProps,
  'leading' | 'trailing' | 'emptyState' | 'scrollToBottomLabel' | 'throttleReveal'
>

function LoadEarlierTurns({
  remaining,
  oldFirstId,
  onLoad,
}: {
  remaining: number
  oldFirstId: string | undefined
  onLoad: () => void
}) {
  const { t } = useTranslation()
  const { scrollToMessage } = useMessageScroller()

  return (
    <div data-slot="transcript-load-earlier" className="m-chat-transcript__load-earlier">
      <Button
        size="sm"
        variant="secondary"
        onPress={() => {
          onLoad()
          if (oldFirstId) {
            requestAnimationFrame(() => {
              scrollToMessage(oldFirstId, { align: 'start', behavior: 'auto' })
              // The control disappears after the final chunk. Put keyboard and
              // screen-reader focus on the row that stayed in place instead of
              // letting it fall back to the document body.
              const oldFirstRow = Array.from(document.querySelectorAll<HTMLElement>('[data-message-id]')).find(
                (element) => element.dataset.messageId === oldFirstId,
              )
              oldFirstRow?.focus({ preventScroll: true })
            })
          }
        }}
      >
        {t('chat.transcript.loadEarlier', { count: remaining })}
      </Button>
    </div>
  )
}

/** How far past the viewport a turn is still drawn, in viewport heights. Two
 *  screens each way is enough that a flick of the wheel never lands on a
 *  placeholder, and few enough that a forty-turn window costs a handful. */
const LAZY_MARGIN_SCREENS = 2

/** What a turn is assumed to be before it has been drawn. Only wrong until the
 *  first time it is, and the layout effect below absorbs the correction when
 *  that happens above the reader. */
const LAZY_ESTIMATE_PX = 160

/**
 * A turn that is not drawn until the reader has come near it.
 *
 * `content-visibility: auto` is the browser's version of this and crashes
 * desktop WebView2 under a long transcript, so it is done by hand: an
 * `IntersectionObserver` with a generous margin says when the turn has come
 * near, and until then it renders a box of an estimated height instead of its
 * rows. The DOM of a forty-turn window measured at four thousand nodes and half
 * a second to mount; with the turns the reader has not reached left as boxes
 * it is the handful at the end.
 *
 * **Drawn once, drawn for good.** The first version boxed a turn again once it
 * had scrolled far enough away, which is what `content-visibility` does — and
 * it cost the stream its following. A turn above the viewport turning back
 * into a shorter box is a height change above the reader; the browser's scroll
 * anchoring moves `scrollTop` up to hold the view still, and the scroller reads
 * an upward move it did not make as the reader taking over, so `follow` became
 * `idle` in the middle of an answer. Growth is the only direction left now,
 * and it only happens above the reader when they scroll up into a box — which
 * is `idle` already, and where the swap compensates for itself (the viewport
 * has the browser's anchoring switched off; see `MessageScrollerViewport`).
 * What is given up is memory for a transcript the reader has walked back
 * through, which the forty-turn window bounds anyway.
 *
 * The scroller is untouched by this. Every turn keeps its `MessageScrollerItem`
 * and its id, so anchoring, the outline and "load earlier" all address the same
 * rows; only what is inside the item changes. The last turns are drawn from
 * the first render regardless: that is where the transcript opens, and the
 * observer only reports after a frame.
 *
 * Without an `IntersectionObserver` — jsdom — everything is drawn.
 */
function LazyTurn({ children, near: initiallyNear }: { children: React.ReactNode; near: boolean }) {
  const ref = useRef<HTMLDivElement | null>(null)
  const [near, setNear] = useState(initiallyNear || typeof IntersectionObserver === 'undefined')
  const revealed = useRef(false)

  useEffect(() => {
    if (near) return
    const el = ref.current
    if (!el || typeof IntersectionObserver === 'undefined') return
    const viewport = el.closest<HTMLElement>('[data-slot="message-scroller-viewport"]')
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return
        revealed.current = true
        setNear(true)
      },
      { root: viewport, rootMargin: `${LAZY_MARGIN_SCREENS * 100}% 0px` },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [near])

  // The rows are taller than the box they replace, and with the browser's own
  // scroll anchoring off (see the viewport) nothing else keeps the reader
  // still when that happens above them. Done here, at the moment of the swap,
  // rather than through `useHeightCompensation`: that observes the turn's own
  // element, which is only mounted by this swap and so never sees it.
  useLayoutEffect(() => {
    if (!near || !revealed.current) return
    revealed.current = false
    const el = ref.current
    const viewport = el?.closest<HTMLElement>('[data-slot="message-scroller-viewport"]')
    if (!el || !viewport || viewport.getAttribute('data-scroll-mode') !== 'idle') return
    if (el.getBoundingClientRect().top >= viewport.getBoundingClientRect().top) return
    viewport.scrollTop += el.offsetHeight - LAZY_ESTIMATE_PX
  }, [near])

  return (
    <div ref={ref} data-slot="lazy-turn" data-near={near || undefined}>
      {near ? children : <div data-slot="lazy-turn-placeholder" style={{ height: LAZY_ESTIMATE_PX }} aria-hidden />}
    </div>
  )
}

/** The turns drawn from the first render, before the observer has said
 *  anything: the transcript opens at its end, so these are the ones on screen. */
const EAGER_TAIL_TURNS = 6

/**
 * Keep the initial DOM bounded without relying on `content-visibility`, which
 * crashes desktop WebView2 under a long scrolling transcript. The first visible
 * id, rather than a count, is retained so appending a live turn never removes a
 * row that the reader may currently be using. Loading a chunk preserves the old
 * first row as the viewport anchor.
 */
function TranscriptTurns({
  turns,
  visibleStart,
  conversationId,
  streaming,
  onDelete,
  onRegenerate,
  onContinue,
  onEdit,
  onRate,
  isChannel,
  isHosted,
  senderNames,
  assistantAvatar,
  noticesByTurn,
}: TranscriptTurnsProps & { visibleStart: number }) {
  return (
    <>
      {turns.slice(visibleStart).map((turn, visibleIndex) => {
        const i = visibleStart + visibleIndex
        const isLastTurn = i === turns.length - 1
        const turnEl = (
          <LazyTurn near={i >= turns.length - EAGER_TAIL_TURNS}>
            <TurnItem
              turn={turn}
              conversationId={conversationId}
              isLastTurn={isLastTurn}
              streaming={streaming}
              // Off the full list, not the window: a day passed between two turns
              // whether or not the earlier one is rendered.
              previousTurnEndedAt={i > 0 ? turnEndedAt(turns[i - 1]) : null}
              questionPosition={questionPositionOf(turns, i)}
              onDelete={onDelete}
              onRegenerate={onRegenerate}
              onContinue={isLastTurn ? onContinue : undefined}
              onEdit={onEdit}
              onRate={onRate}
              isChannel={isChannel}
              isHosted={isHosted}
              senderNames={senderNames}
              assistantAvatar={assistantAvatar}
              notices={turn.turnId === null ? undefined : noticesByTurn?.get(turn.turnId)}
            />
          </LazyTurn>
        )
        // Turns hold many messages each, so the reveal animation covers fewer
        // items than the old per-message window did.
        if (i >= turns.length - 2) {
          return (
            <MotionMessageScrollerItem
              key={turn.id}
              messageId={turn.id}
              scrollAnchor={turn.userMessage != null}
              tabIndex={-1}
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.28, ease: [0.23, 1, 0.32, 1] }}
            >
              {turnEl}
            </MotionMessageScrollerItem>
          )
        }
        return (
          <MessageScrollerItem key={turn.id} messageId={turn.id} scrollAnchor={turn.userMessage != null} tabIndex={-1}>
            {turnEl}
          </MessageScrollerItem>
        )
      })}
    </>
  )
}

/**
 * The scrolling transcript: everything between the toolbar and the composer.
 *
 * Split out of `chat-view` so the scroll behaviour can be driven from the dev
 * playground with synthetic turns. Anything that changes how a turn is measured
 * or anchored has to be exercised against the real rows, not a stand-in.
 */
export function ChatTranscript({
  turns,
  conversationId,
  streaming,
  onDelete,
  onRegenerate,
  onContinue,
  onEdit,
  onRate,
  isChannel,
  isHosted,
  senderNames,
  assistantAvatar,
  leading,
  trailing,
  noticesByTurn,
  emptyState,
  scrollToBottomLabel,
  throttleReveal = false,
}: ChatTranscriptProps) {
  const lastTurn = turns[turns.length - 1]
  const throttleRevealRef = useRef(throttleReveal)
  useLayoutEffect(() => {
    throttleRevealRef.current = throttleReveal
  }, [throttleReveal])

  // The paced reveal's view of this transcript (`useRevealedText`). Dated
  // from the first render that had turns, not from mount: a conversation that
  // opens empty and hydrates a moment later would otherwise take every bubble
  // in it for one that arrived live, and replay text already written.
  const [hydratedAt, setHydratedAt] = useState<number | null>(null)
  const hasTurns = turns.length > 0
  useLayoutEffect(() => {
    if (hasTurns) setHydratedAt((at) => at ?? performance.now())
  }, [hasTurns])
  const [revealingKeys, setRevealingKeys] = useState<ReadonlySet<string>>(() => new Set())
  const report = useCallback((key: string, on: boolean) => {
    setRevealingKeys((current) => {
      if (current.has(key) === on) return current
      const next = new Set(current)
      if (on) next.add(key)
      else next.delete(key)
      return next
    })
  }, [])
  const revealHost = useMemo(
    () => ({
      mountedAt: hydratedAt ?? Number.POSITIVE_INFINITY,
      report,
      getRenderIntervalMs: () => (throttleRevealRef.current ? BACKGROUND_RENDER_INTERVAL_MS : MIN_RENDER_INTERVAL_MS),
    }),
    [hydratedAt, report],
  )
  const revealing = revealingKeys.size > 0

  const [windowState, setWindowState] = useState<{ conversationId: string; firstVisibleId: string | null }>(() => ({
    conversationId,
    firstVisibleId: null,
  }))
  const rememberedId = windowState.conversationId === conversationId ? windowState.firstVisibleId : null
  const defaultStart = Math.max(0, turns.length - TRANSCRIPT_WINDOW_TURNS)
  const rememberedStart = rememberedId ? turns.findIndex((turn) => turn.id === rememberedId) : -1
  const visibleStart = rememberedStart >= 0 ? rememberedStart : defaultStart
  const visibleTurns = turns.slice(visibleStart)

  // The conversation can first render empty and hydrate with hundreds of
  // turns. Remember the bounded start after that load, and recover if a branch
  // switch removes the row that used to anchor this window.
  useEffect(() => {
    const firstVisibleId = turns[visibleStart]?.id ?? null
    setWindowState((current) => {
      if (current.conversationId === conversationId && current.firstVisibleId === firstVisibleId) return current
      return { conversationId, firstVisibleId }
    })
  }, [conversationId, turns, visibleStart])

  return (
    // Which conversation everything below is drawing, for the per-conversation
    // state it keeps — panel expansion, fold badges, a delegated run's pending
    // question. They used to read `activeId`, which is the conversation the
    // *window* is on and the wrong answer inside the sub-agent sheet.
    <TranscriptConversationProvider value={conversationId}>
      <RevealHostContext value={revealHost}>
        <FilePreviewProvider conversationId={conversationId}>
          <LazyMotion features={domAnimation}>
            <MessageScrollerProvider
              autoScroll
              defaultScrollPosition="last-anchor"
              // Count changes identify a genuinely new live turn, including queued
              // turns, while surviving the optimistic row's persisted-id re-key.
              // A non-streaming branch/history update must not re-arm follow.
              followKey={streaming ? turns.length : null}
              scrollPreviousItemPeek={48}
            >
              <ImeScrollSync />
              <AnswerSettle
                streaming={streaming || revealing}
                anchorId={lastTurn ? answerAnchorId(lastTurn.id) : null}
              />
              <PendingReveal conversationId={conversationId} turns={turns} />
              <MessageScroller className="m-chat-transcript__scroller">
                <MessageScrollerViewport>
                  <MessageScrollerContent className="m-chat-transcript__content">
                    {leading}
                    {visibleStart > 0 && (
                      <LoadEarlierTurns
                        remaining={visibleStart}
                        oldFirstId={turns[visibleStart]?.id}
                        onLoad={() => {
                          const nextStart = Math.max(0, visibleStart - TRANSCRIPT_WINDOW_TURNS)
                          setWindowState({ conversationId, firstVisibleId: turns[nextStart]?.id ?? null })
                        }}
                      />
                    )}
                    <TranscriptTurns
                      turns={turns}
                      visibleStart={visibleStart}
                      conversationId={conversationId}
                      streaming={streaming}
                      onDelete={onDelete}
                      onRegenerate={onRegenerate}
                      onContinue={onContinue}
                      onEdit={onEdit}
                      onRate={onRate}
                      isChannel={isChannel}
                      isHosted={isHosted}
                      senderNames={senderNames}
                      assistantAvatar={assistantAvatar}
                      noticesByTurn={noticesByTurn}
                    />
                    {trailing}
                    {emptyState}
                  </MessageScrollerContent>
                </MessageScrollerViewport>
                <TooltipTrigger>
                  <MessageScrollerButton aria-label={scrollToBottomLabel} />
                  <Tooltip>{scrollToBottomLabel}</Tooltip>
                </TooltipTrigger>
                {/* Inside the scroller, not beside it: it reads the reading line off
                the same context, and the root is already the positioned
                ancestor. */}
                <TurnOutline turns={visibleTurns} />
              </MessageScroller>
            </MessageScrollerProvider>
          </LazyMotion>
        </FilePreviewProvider>
      </RevealHostContext>
    </TranscriptConversationProvider>
  )
}
