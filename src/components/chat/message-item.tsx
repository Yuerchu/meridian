import './message-item.css'
import React, { useState, useCallback, useMemo, useRef, useEffect } from 'react'
import { mergeProps, useFocusWithin, useHover } from 'react-aria'
import { useTranslation } from 'react-i18next'
import {
  Bin,
  BookOpen,
  Brain,
  Check,
  Copy,
  CursorText,
  File,
  Info,
  Mic,
  Pen,
  RefreshCw,
  Search,
  SquareTerminal,
  ThumbsDown,
  ThumbsUp,
  X,
} from '@keyline-icons/react/two-tone'
import { ModelIcon } from '@/components/ui/model-icon'
import { HostedAgentGlyph } from '@/components/ui/agent-icon'
import { ActionButton } from '@/components/ui/action-button'
import { useConfirm } from '@/hooks/use-confirm'
import { ConversationRefChips } from './conversation-ref-chips'
import { MarkdownContent } from './markdown-content'
import { useRevealedText } from '@/hooks/use-revealed-text'
import { CopyButton } from '@/components/ui/copy-button'
import { Avatar } from '@/components/yuerchu-ui/components/avatar/avatar'
import { TextArea } from '@/components/yuerchu-ui/components/text-area/text-area'
import { ThinkingState } from '@/components/yuerchu-ui/components/thinking-state/thinking-state'
import { Menu, MenuItem, MenuSeparator } from '@/components/yuerchu-ui/components/menu/menu'
import { Popover } from '@/components/yuerchu-ui/components/popover/popover'
import {
  AttachmentList,
  AttachmentPreview,
} from '@/components/yuerchu-ui/components/attachment-preview/attachment-preview'
import {
  Bubble,
  BubbleContent,
  BubbleFoldBadge,
  BubbleTime,
  BUBBLE_RUN_GAP,
  MessageGroupAssistant,
  MessageGroupAvatar,
  MessageGroupBubbles,
  MessageGroupFooter,
  MessageGroupHeader,
  MessageGroupUser,
} from '@/components/yuerchu-ui/components/chat-bubble/chat-bubble'
import { ChatToolPresentationProvider } from '@/components/yuerchu-ui/components/chat-tool/chat-tool'
import { useConversationStore } from '@/stores/conversation-store'
import { selectVisibleConversationIds, useSplitLayoutStore } from '@/stores/split-layout-store'
import { useTranscriptConversationId } from '@/hooks/use-transcript-conversation'
import { ErrorBoundary } from '@/components/error-boundary'

import { assetSrc } from '@/lib/asset-src'
import { writeClipboard } from '@/lib/clipboard'
import { errorMessage } from '@/lib/error-message'
import { parseUserContent } from '@/lib/message-content'
import { parseVoiceAssistMessage } from '@/lib/voice-assist-context'
import { usePanelExpansion } from '@/hooks/use-panel-expansion'
import { isCoarsePointer, isSubmitKey } from '@/hooks/use-coarse-pointer'
import { useClockTime } from '@/hooks/use-clock-time'
import { SelectTextModal } from './select-text-modal'
import { ToolCallBlock } from './tool-call-block'
import { ThinkingRow } from './thinking-block'
import { SubAgentGroup, delegationOf } from './sub-agent-group'
import { lastRoundTiming, type Turn } from '@/lib/turns'
import { bubbleCopyText } from '@/lib/message-groups'
import type { AssistantGroup, BubbleModel, BubblePosition, FoldKind, FoldedCalls } from '@/lib/message-groups'
import type { MessageRating, MessageViewModel as MessageData } from '@/types'
import type { SenderNames } from '@/hooks/use-sender-names'
import { TurnInfo } from './turn-info'
import { ShellCommandBubble } from './shell-command-bubble'
import { VoiceAssistContextFoot, VoiceAssistContextPanel } from './voice-assist-context-block'
import { WorkRecordCard, WorkRecordDrawer } from './work-record-card'
import { titleIfTruncated } from '@/lib/truncation'

function joinClasses(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ')
}

/**
 * Who is speaking: the assistant's own picture when it has one, otherwise the
 * logo of the model that wrote the row.
 *
 * `ModelIcon` matches on the model name and falls back to a generic mark of its
 * own, so a model nobody has a logo for still lands as something round rather
 * than a hole.
 *
 * **A hosted session is named by its agent, not by its model id.** Neither of
 * the two values above is about it: `src` is this app's default assistant, and
 * `model_id` is whatever the agent reported — Claude Code's default answers
 * `"default"`, a real value that names no model and matches no logo, which is
 * why the row wore an empty circle.
 */
export function AssistantAvatar({
  src,
  modelId,
  hosted,
}: {
  src?: string | null
  modelId?: string | null
  hosted?: boolean
}) {
  return (
    <MessageGroupAvatar className="m-message-item__avatar">
      {!hosted && src ? (
        <Avatar src={src} name={modelId || 'Assistant'} size="md" isDecorative />
      ) : hosted ? (
        <HostedAgentGlyph />
      ) : (
        <ModelIcon model={modelId ?? undefined} size={32} shape="circle" />
      )}
    </MessageGroupAvatar>
  )
}

interface ParsedChannelContent {
  senderPrefix: string | null
  quotedMessage: { sender: string; content: string } | null
  body: string
}

function parseChannelContent(content: string): ParsedChannelContent {
  let remaining = content

  let quotedMessage: ParsedChannelContent['quotedMessage'] = null
  const quoteMatch = remaining.match(/^<quoted_message sender="([^"]+)">([\s\S]*?)<\/quoted_message>\n?/)
  if (quoteMatch) {
    quotedMessage = { sender: quoteMatch[1], content: quoteMatch[2] }
    remaining = remaining.slice(quoteMatch[0].length)
  }

  let senderPrefix: string | null = null
  const senderMatch = remaining.match(/^\[([^\]]+\(\d+\))\]\s*/)
  if (senderMatch) {
    senderPrefix = senderMatch[1]
    remaining = remaining.slice(senderMatch[0].length)
  }

  return { senderPrefix, quotedMessage, body: remaining }
}

/**
 * Who to credit above a user bubble.
 *
 * The row stores an id and nothing else, so the nickname is looked up — it
 * changes, and a stored copy would freeze. History written before attribution
 * became structural has no id at all and still carries the old `[nick(id)]`
 * marker in its body, which is what `legacyPrefix` recovers. An id with no
 * nickname on file shows as the bare number: still enough to tell two people
 * apart, which is the whole point.
 */
function speakerLabel(
  senderId: number | null | undefined,
  names: SenderNames | undefined,
  legacyPrefix: string | null,
): string | null {
  if (senderId == null) return legacyPrefix
  return names?.[senderId] ?? String(senderId)
}

function QuotedMessageBlock({ sender, content }: { sender: string; content: string }) {
  return (
    <div data-slot="quoted-message" className="m-message-item__quoted">
      <span data-slot="quoted-message-sender" className="m-message-item__quoted-sender">
        {sender}
      </span>
      <p
        data-slot="quoted-message-content"
        onPointerEnter={titleIfTruncated}
        className="m-message-item__quoted-content"
      >
        {content}
      </p>
    </div>
  )
}

const MemoToolCallBlock = React.memo(ToolCallBlock)

/** The time a bubble was sent, as the trailer of its text. Nothing for rows
 *  written before per-message timestamps, whose clock reads zero. */
function SentAt({ at }: { at: number }) {
  const clock = useClockTime()
  if (!(at > 0)) return null
  return <BubbleTime dateTime={new Date(at).toISOString()}>{clock.format(at)}</BubbleTime>
}

export interface UserMessageProps {
  message: MessageData
  onDelete?: (id: string) => void
  onEdit?: (id: string, content: string) => void
  isChannel?: boolean
  /** Nicknames for the ids on user rows. Only a group has more than one. */
  senderNames?: SenderNames
  /** Where this sits in a run of unanswered questions — the corners. */
  position?: BubblePosition
}

/**
 * What the person said: a bubble against the right edge, laid out the way
 * the model's are. Its head is what the message carried — the speaker in a
 * group, the message it quoted, the conversations it referenced, its
 * attachments — above what it said, and the time sits at the end of the last
 * line or, with nothing said, on a foot line of its own. Stickers stay
 * outside the bubble, as the model's do. `position` is the run treatment
 * `questionPositionOf` decided; the bubble reads nothing off its siblings.
 */
/**
 * Copy from a context menu, which closes on the press and so has nowhere to
 * say the copy was refused. The failure goes to the window's conversation, to
 * a status row of its own under the last turn — not `error`, which may be
 * holding a failed send that matters more — and the next copy that succeeds
 * takes it away. The window's conversation rather than the transcript's own:
 * the sub-agent sheet draws a delegated run's, which has no status row.
 */
// Every message's menu writes the one slot, so the latest copy is counted
// across all of them: a slow refusal from an earlier copy must not come back
// over the success of a later one.
let latestMenuCopy = 0

function useMenuCopy() {
  const { t } = useTranslation()
  const transcriptId = useTranscriptConversationId()
  const activeId = useConversationStore((s) => s.activeId)
  const setClipboardError = useConversationStore((s) => s.setClipboardError)
  return useCallback(
    (text: string) => {
      // Sub-agent sheets have no status row of their own, so only route errors
      // to the transcript's own conversation when it is actually a visible pane.
      const splitVisible = selectVisibleConversationIds(useSplitLayoutStore.getState())
      const targetId = transcriptId && splitVisible.has(transcriptId) ? transcriptId : activeId
      const attempt = ++latestMenuCopy
      writeClipboard(text).then(
        () => attempt === latestMenuCopy && targetId && setClipboardError(targetId, null),
        (reason: unknown) =>
          attempt === latestMenuCopy &&
          targetId &&
          setClipboardError(targetId, t('common.copyFailed', { error: errorMessage(reason) })),
      )
    },
    [activeId, setClipboardError, t, transcriptId],
  )
}

export const UserMessage = React.memo(function UserMessage({
  message,
  onDelete,
  onEdit,
  isChannel,
  senderNames,
  position = 'single',
}: UserMessageProps) {
  const { t } = useTranslation()
  const menuCopy = useMenuCopy()

  // User messages with attachments are stored as a JSON array of parts.
  const parsedUser = useMemo(() => {
    const { parts, text, copyText } = parseUserContent(message.content)
    return { contentParts: parts, copyText, textContent: text }
  }, [message.content])
  const [editing, setEditing] = useState(false)
  const [editText, setEditText] = useState('')
  const editRef = useRef<HTMLTextAreaElement>(null)
  const editButtonRef = useRef<HTMLButtonElement>(null)
  const restoreEditFocus = useRef(false)
  const [selectedText, setSelectedText] = useState('')
  const [showSelectText, setShowSelectText] = useState(false)
  // Evaluated once per render rather than stored: `matchMedia` is synchronous
  // and a device does not grow a mouse mid-conversation.
  const coarse = isCoarsePointer()

  const { confirm, confirmDialog } = useConfirm()
  const requestDelete = useCallback(async () => {
    if (await confirm({ description: t('confirm.deleteMessage'), confirmLabel: t('common.delete'), tone: 'danger' }))
      onDelete?.(message.id)
  }, [confirm, t, onDelete, message.id])

  const userMenuAnchorRef = useRef<HTMLSpanElement>(null)
  const [userMenuAnchor, setUserMenuAnchor] = useState<{ x: number; y: number } | null>(null)
  const handleUserContextMenu = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    if (event.defaultPrevented) return
    event.preventDefault()
    setSelectedText(window.getSelection()?.toString()?.trim() ?? '')
    setUserMenuAnchor({ x: event.clientX, y: event.clientY })
  }, [])

  useEffect(() => {
    if (editing && editRef.current) {
      const ta = editRef.current
      ta.focus()
      ta.setSelectionRange(ta.value.length, ta.value.length)
      ta.style.height = 'auto'
      ta.style.height = ta.scrollHeight + 'px'
      return
    }
    if (restoreEditFocus.current) {
      restoreEditFocus.current = false
      editButtonRef.current?.focus()
    }
  }, [editing])

  const handleStartEdit = useCallback(() => {
    setEditText(message.content)
    setEditing(true)
  }, [message.content])

  const handleSaveEdit = useCallback(() => {
    const trimmed = editText.trim()
    if (trimmed && trimmed !== message.content && onEdit) {
      onEdit(message.id, trimmed)
    }
    restoreEditFocus.current = true
    setEditing(false)
  }, [editText, message.content, message.id, onEdit])

  // Asks only when there is something to lose, measured as saving measures it:
  // an edit that only added whitespace would save nothing either. Escape is
  // one stray key away from a rewritten paragraph.
  const handleCancelEdit = useCallback(async () => {
    if (
      editText.trim() !== message.content.trim() &&
      !(await confirm({ description: t('chat.discardEdit'), confirmLabel: t('common.discardChanges') }))
    ) {
      return
    }
    restoreEditFocus.current = true
    setEditing(false)
  }, [confirm, editText, message.content, t])

  const handleEditKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'Escape') {
        void handleCancelEdit()
      } else if (isSubmitKey(e)) {
        e.preventDefault()
        handleSaveEdit()
      }
    },
    [handleCancelEdit, handleSaveEdit],
  )

  const { contentParts, copyText, textContent } = parsedUser
  const canEdit = !!onEdit && !contentParts
  const { senderPrefix, quotedMessage, body } = isChannel
    ? parseChannelContent(textContent)
    : { senderPrefix: null, quotedMessage: null, body: textContent }
  const { utterance: displayBody, context: voiceAssistContext } = useMemo(() => parseVoiceAssistMessage(body), [body])
  const { isExpanded: voiceContextExpanded, onExpandedChange: setVoiceContextExpanded } = usePanelExpansion(
    `${message.id}:voice-context`,
    false,
    false,
  )
  const voiceContextPanelId = `voice-context-${message.id.replace(/[^\w-]/g, '_')}`
  const userCopyText = voiceAssistContext && displayBody.trim() ? displayBody : copyText
  const speaker = isChannel ? speakerLabel(message.sender_id, senderNames, senderPrefix) : null

  const hasAttachments = !!contentParts && contentParts.some((p) => p.type === 'image_url' || p.type === 'file')
  const hasRefs = message.context_items.some((item) => item.kind === 'conversation')
  const hasBody = !!displayBody || message.source === 'voice'
  const hasBubble = hasBody || !!voiceAssistContext || !!quotedMessage || hasRefs || hasAttachments

  if (message.source === 'shell') {
    return (
      <>
        <MessageGroupUser>
          <ShellCommandBubble message={message} position={position} />
          <MessageGroupFooter className="m-message-item__footer-actions">
            <CopyButton text={copyText} />
            {onDelete && (
              <ActionButton
                label={t('chat.delete')}
                onClick={requestDelete}
                className="m-message-item__delete-btn"
                icon={Bin}
              />
            )}
          </MessageGroupFooter>
        </MessageGroupUser>
        {confirmDialog}
      </>
    )
  }

  const userContent = (
    <>
      <MessageGroupUser className="m-message-item__user-group" onContextMenu={handleUserContextMenu}>
        {editing ? (
          // Full width while editing. A bubble is sized to what it says, but
          // an edit box is sized to what you are about to say — and the
          // 80% cap turned a message being rewritten into a narrow column
          // with the text reflowing under the caret.
          <Bubble align="end" variant="outline" className="m-message-item__edit-bubble">
            <BubbleContent>
              <div className="m-message-item__edit-field">
                <TextArea
                  ref={editRef}
                  aria-label={t('chat.editMessage')}
                  value={editText}
                  onChange={setEditText}
                  onKeyDown={handleEditKeyDown}
                  rows={1}
                />
              </div>
              <div data-slot="message-edit-actions" className="m-message-item__edit-actions">
                <ActionButton label={t('chat.cancelEdit')} onClick={handleCancelEdit} icon={X} />
                <ActionButton label={t('chat.saveEdit')} onClick={handleSaveEdit} icon={Check} />
              </div>
            </BubbleContent>
          </Bubble>
        ) : (
          <>
            {hasBubble && (
              <Bubble align="end" variant="user" position={position}>
                <BubbleContent>
                  {speaker && (
                    <MessageGroupHeader className="m-message-item__user-speaker">{speaker}</MessageGroupHeader>
                  )}
                  {quotedMessage && (
                    <QuotedMessageBlock sender={quotedMessage.sender} content={quotedMessage.content} />
                  )}
                  {hasRefs && <ConversationRefChips items={message.context_items} className="m-message-item__refs" />}
                  {hasAttachments && (
                    <div data-slot="user-message-attachments" className="m-message-item__attachments">
                      <AttachmentList>
                        {contentParts!
                          .filter((p) => p.type === 'image_url')
                          .map((p, i) => (
                            <AttachmentPreview
                              key={`img-${i}`}
                              name={t('chat.attachedImage')}
                              imageUrl={assetSrc(p.image_url?.url)}
                            />
                          ))}
                        {contentParts!
                          .filter((p) => p.type === 'file')
                          .map((p, i) => (
                            <AttachmentPreview key={`file-${i}`} name={p.file?.name || t('chat.attachedFile')} />
                          ))}
                      </AttachmentList>
                    </div>
                  )}
                  {hasBody ? (
                    // `flow-root` contains the floated time, so the bubble's
                    // own padding wraps it instead of clipping it.
                    <div data-slot="user-message-body" className="m-message-item__user-body">
                      {message.source === 'voice' && (
                        <Mic className="m-message-item__voice-icon" aria-label={t('chat.voice.badge')} />
                      )}
                      {displayBody}
                      {!voiceAssistContext && (
                        <span data-slot="user-message-time" className="m-message-item__user-time">
                          <SentAt at={message.created_at} />
                        </span>
                      )}
                    </div>
                  ) : !voiceAssistContext ? (
                    // Nothing said, only carried: the time takes a foot line
                    // of its own, where a bubble with badges puts it.
                    <div data-slot="user-message-foot" className="m-message-item__user-foot">
                      <SentAt at={message.created_at} />
                    </div>
                  ) : null}
                  {voiceAssistContext && (
                    <VoiceAssistContextFoot
                      context={voiceAssistContext}
                      expanded={voiceContextExpanded}
                      panelId={voiceContextPanelId}
                      onToggle={() => setVoiceContextExpanded(!voiceContextExpanded)}
                      time={message.created_at > 0 ? <SentAt at={message.created_at} /> : null}
                    />
                  )}
                </BubbleContent>
                {voiceAssistContext && voiceContextExpanded && (
                  <VoiceAssistContextPanel id={voiceContextPanelId} context={voiceAssistContext} />
                )}
              </Bubble>
            )}
            {contentParts
              ?.filter((part) => part.type === 'sticker' && part.sticker_id)
              .map((part, index) => (
                <div
                  key={`sticker-${index}`}
                  data-align="end"
                  className="m-message-item__sticker"
                  data-slot="user-sticker"
                >
                  <Bubble align="end" variant="muted" position="single">
                    <BubbleContent>{part.name ? `[${part.name}]` : t('chat.archivedSticker')}</BubbleContent>
                  </Bubble>
                </div>
              ))}
            <MessageGroupFooter className="m-message-item__footer-actions">
              {canEdit && (
                <ActionButton ref={editButtonRef} label={t('chat.edit')} onClick={handleStartEdit} icon={Pen} />
              )}
              <CopyButton text={userCopyText} />
              {onDelete && (
                <ActionButton
                  label={t('chat.delete')}
                  onClick={requestDelete}
                  className="m-message-item__delete-btn"
                  icon={Bin}
                />
              )}
            </MessageGroupFooter>
          </>
        )}
      </MessageGroupUser>
      <span
        ref={userMenuAnchorRef}
        aria-hidden
        style={{
          position: 'fixed',
          width: 0,
          height: 0,
          pointerEvents: 'none',
          left: userMenuAnchor?.x ?? 0,
          top: userMenuAnchor?.y ?? 0,
        }}
      />
      <Popover
        triggerRef={userMenuAnchorRef}
        isOpen={userMenuAnchor !== null}
        onOpenChange={(open) => {
          if (!open) setUserMenuAnchor(null)
        }}
        placement="bottom start"
        offset={0}
      >
        <Menu variant="inline" aria-label={t('contextMenu.messageActions')} onAction={() => setUserMenuAnchor(null)}>
          {selectedText && (
            <MenuItem
              id="copy-selection"
              textValue={t('contextMenu.copySelection')}
              icon={<Copy />}
              onAction={() => menuCopy(selectedText)}
            >
              {t('contextMenu.copySelection')}
            </MenuItem>
          )}
          {selectedText && <MenuSeparator />}
          {canEdit && (
            <MenuItem id="edit" textValue={t('chat.edit')} icon={<Pen />} onAction={handleStartEdit}>
              {t('chat.edit')}
            </MenuItem>
          )}
          <MenuItem id="copy" textValue={t('chat.copy')} icon={<Copy />} onAction={() => menuCopy(userCopyText)}>
            {t('chat.copy')}
          </MenuItem>
          {coarse && (
            <MenuItem
              id="select-text"
              textValue={t('contextMenu.selectText')}
              icon={<CursorText />}
              onAction={() => setShowSelectText(true)}
            >
              {t('contextMenu.selectText')}
            </MenuItem>
          )}
          {onDelete && <MenuSeparator />}
          {onDelete && (
            // Deleting the question takes its whole subtree — every answer
            // and every later exchange hangs off it — so the menu says so
            // beside "copy", which only ever means this bubble.
            <MenuItem
              id="delete"
              textValue={t('chat.turnAction.delete')}
              tone="danger"
              icon={<Bin />}
              onAction={() => void requestDelete()}
            >
              {t('chat.turnAction.delete')}
            </MenuItem>
          )}
        </Menu>
      </Popover>
    </>
  )

  return (
    <>
      {userContent}
      {coarse && <SelectTextModal text={userCopyText} isOpen={showSelectText} onOpenChange={setShowSelectText} />}
      {confirmDialog}
    </>
  )
})

const FOLD_ICONS: Record<FoldKind, React.ComponentType<{ className?: string; 'aria-hidden'?: boolean }>> = {
  commands: SquareTerminal,
  files: File,
  searches: Search,
  skills: BookOpen,
  memory: Brain,
  context: Info,
}

function singleSkillName(fold: FoldedCalls): string | null {
  if (fold.kind !== 'skills' || fold.count !== 1) return null
  try {
    const args = JSON.parse(fold.tools[0].arguments) as { skill_name?: unknown; skill?: unknown }
    const name =
      typeof args.skill_name === 'string' ? args.skill_name : typeof args.skill === 'string' ? args.skill : ''
    return name.trim() || null
  } catch {
    return null
  }
}

/**
 * Which badges the reader has opened. In the store, beside the panel choices,
 * for the same reason those are: the transcript is reloaded when a turn ends,
 * which remounts every bubble, and a badge that snapped shut at that moment
 * would be one the reader has to open twice. Outside a conversation — the
 * playground — the choice is kept here.
 *
 * One string rather than one subscription per badge, so a bubble with three
 * badges re-renders once when any of them changes and never when none has.
 */
function useFoldExpansion(folded: FoldedCalls[]) {
  // The transcript's conversation, not the window's: the same rule
  // `usePanelExpansion` follows, and for the same reason.
  const conversationId = useTranscriptConversationId()
  const stored = useConversationStore((s) => {
    if (!conversationId) return ''
    const panels = s.sessions[conversationId]?.expandedPanels
    return folded.map((f) => (panels?.[f.key] ? '1' : '0')).join('')
  })
  const setPanelExpanded = useConversationStore((s) => s.setPanelExpanded)
  const [local, setLocal] = useState<Record<string, boolean>>({})
  const isOpen = useCallback(
    (key: string) => {
      if (!conversationId) return local[key] ?? false
      const i = folded.findIndex((f) => f.key === key)
      return stored[i] === '1'
    },
    [conversationId, folded, local, stored],
  )
  const toggle = useCallback(
    (key: string) => {
      const next = !isOpen(key)
      if (conversationId) setPanelExpanded(conversationId, key, next)
      else setLocal((current) => ({ ...current, [key]: next }))
    },
    [conversationId, isOpen, setPanelExpanded],
  )
  return { isOpen, toggle }
}

/** The badges standing in for a bubble's folded calls, in a row.
 *
 *  `aria-expanded` and no `aria-controls`: what a badge opens is several
 *  blocks rather than one panel, and they are the bubble's own children now.
 *  Naming one of them would be naming an arbitrary one; wrapping them so there
 *  is something to name would cost them their fill and their corners, which
 *  `bubble.tsx` gives to direct children only. */
function FoldBadges({
  folded,
  isOpen,
  toggle,
}: {
  folded: FoldedCalls[]
  isOpen: (key: string) => boolean
  toggle: (key: string) => void
}) {
  const { t } = useTranslation()
  return (
    <div data-slot="bubble-fold-badges" className="m-message-item__fold-badges">
      {folded.map((fold) => {
        const Icon = FOLD_ICONS[fold.kind]
        const skillName = singleSkillName(fold)
        const text = skillName
          ? t('chat.tool.fold.skillSingle', { name: skillName })
          : t(`chat.tool.fold.${fold.kind}`, { count: fold.count })
        return (
          <BubbleFoldBadge key={fold.key} expanded={isOpen(fold.key)} onPress={() => toggle(fold.key)}>
            <Icon aria-hidden className="m-message-item__fold-icon" />
            {text}
          </BubbleFoldBadge>
        )
      })}
    </div>
  )
}

/**
 * The keys a badge opens into: a keyboard of their own, boxed like a panel,
 * under the bubble and above its ordinary keyboard.
 *
 * Nothing of a folded call exists in the DOM until its badge is opened. That
 * is the point of folding rather than merely hiding: a closed disclosure
 * panel still holds its highlighted file, and sixty of them is what made a
 * long research turn stop scrolling.
 */
function FoldPanels({
  folded,
  isOpen,
  renderError,
}: {
  folded: FoldedCalls[]
  isOpen: (key: string) => boolean
  renderError: React.ReactNode
}) {
  const open = folded.filter((fold) => isOpen(fold.key))
  if (open.length === 0) return null
  // No box around them, and none between them and the bubble: what a badge
  // opens is the blocks themselves, and a block is a block wherever it came
  // from. A wrapper would also break the rule `bubble.tsx` styles them with —
  // it reads the bubble's *direct* children, so a block one level down would
  // lose its fill and its corners.
  return (
    <ChatToolPresentationProvider value="bubble">
      {open.map((fold) =>
        fold.tools.map((tool, i) => (
          <ErrorBoundary key={`${fold.key}:${tool.call_id}:${i}`} fallback={renderError}>
            <MemoToolCallBlock data={tool} queued={false} />
          </ErrorBoundary>
        )),
      )}
    </ChatToolPresentationProvider>
  )
}

/** The last line of a bubble that folded something: its badges on the left,
 *  the time on the right — the shape a messenger gives a message's footer. */
function FoldRow({
  folded,
  isOpen,
  toggle,
  at,
  isStreaming,
}: {
  folded: FoldedCalls[]
  isOpen: (key: string) => boolean
  toggle: (key: string) => void
  at: number
  isStreaming: boolean
}) {
  return (
    <div data-slot="bubble-fold-row" className="m-message-item__fold-row">
      <FoldBadges folded={folded} isOpen={isOpen} toggle={toggle} />
      {!isStreaming && <SentAt at={at} />}
    </div>
  )
}

/** The calls a bubble made, in the order the model made them: one block each,
 *  siblings of the prose in the same bubble — see `bubble.tsx`. The reasoning
 *  is not one of them; it is `ThinkingRow`, at the head of the prose block. */
function BubbleKeys({
  bubble,
  renderError,
}: {
  bubble: Extract<BubbleModel, { kind: 'text' | 'tools-only' }>
  renderError: React.ReactNode
}) {
  if (bubble.tools.length === 0) return null
  // The delegations a round made together are one group, drawn first: the
  // runs are what the round is waiting on, and three keys side by side said
  // nothing about which of them still was. A call whose arguments are still
  // streaming is not a delegation yet and stays a key.
  const runs = bubble.tools.filter((tool) => delegationOf(tool) !== null)
  const keys = bubble.tools.map((tool, i) => [tool, i] as const).filter(([tool]) => delegationOf(tool) === null)
  return (
    <ChatToolPresentationProvider value="bubble">
      {runs.length > 0 && (
        <ErrorBoundary fallback={renderError}>
          <SubAgentGroup calls={runs} />
        </ErrorBoundary>
      )}
      {keys.map(([tool, i]) => (
        <ErrorBoundary key={`${tool.call_id}:${i}`} fallback={renderError}>
          <MemoToolCallBlock data={tool} queued={bubble.queued[i]} />
        </ErrorBoundary>
      ))}
    </ChatToolPresentationProvider>
  )
}

const NO_FOLDS: FoldedCalls[] = []

const AssistantBubble = React.memo(function AssistantBubble({
  bubble,
  header,
  workingLabel,
  isChannel,
  renderError,
  onOpenRecord,
}: {
  bubble: BubbleModel
  /** Who is speaking, on the first bubble of the run only. */
  header: string | null
  /** Optional retry status shown beside the thinking indicator. */
  workingLabel: string | null
  isChannel?: boolean
  renderError: React.ReactNode
  onOpenRecord?: (key: string) => void
}) {
  const { t } = useTranslation()
  const folded = 'folded' in bubble ? bubble.folded : NO_FOLDS
  const { isOpen, toggle } = useFoldExpansion(folded)
  // Paced only for prose: reasoning and tool calls appear as they arrive, so a
  // thought or a call never waits behind text still being drawn.
  const revealed = useRevealedText(
    bubble.key,
    bubble.kind === 'text' ? bubble.text : '',
    bubble.kind === 'text' && bubble.isStreaming,
  )
  // Memoized so `MarkdownContent`'s `React.memo` stays intact across streaming
  // frames instead of invalidating on a fresh `<SentAt />` element every 24 ms.
  const hasFolds = folded.length > 0
  const trailer = useMemo(() => (hasFolds ? null : <SentAt at={bubble.createdAt} />), [hasFolds, bubble.createdAt])

  if (bubble.kind === 'record') {
    return (
      <WorkRecordCard
        bubble={bubble}
        time={<SentAt at={bubble.createdAt} />}
        onOpen={() => onOpenRecord?.(bubble.key)}
      />
    )
  }
  if (bubble.kind === 'sticker') {
    return (
      <div
        data-align="start"
        className="m-message-item__sticker"
        data-slot="assistant-sticker"
        data-bubble-key={bubble.key}
      >
        <Bubble variant="muted" position="single">
          <BubbleContent>{bubble.name ? `[${bubble.name}]` : t('chat.archivedSticker')}</BubbleContent>
        </Bubble>
      </div>
    )
  }
  if (bubble.kind === 'working') {
    return (
      // The typing indicator: the next bubble of the run, with `ThinkingState`
      // inside a `role="status"` wrapper (so it is announced once, not on the
      // bubble itself), and `data-working` is how the tests find the sign of
      // life without knowing its wording.
      <Bubble variant="assistant" position={bubble.position} data-working="true" data-bubble-key={bubble.key}>
        <BubbleContent>
          <div role="status" className="m-message-item__working">
            <ThinkingState status="thinking" />
            {workingLabel && <span className="m-message-item__working-note">{workingLabel}</span>}
          </div>
        </BubbleContent>
      </Bubble>
    )
  }
  const panels = <FoldPanels folded={folded} isOpen={isOpen} renderError={renderError} />
  if (bubble.kind === 'summary') {
    return (
      <Bubble
        variant="assistant"
        position={bubble.position}
        data-bubble-key={bubble.key}
        className="m-message-item__full-bubble"
      >
        <BubbleContent className="m-message-item__full-bubble">
          <FoldRow folded={folded} isOpen={isOpen} toggle={toggle} at={bubble.createdAt} isStreaming={false} />
        </BubbleContent>
        {panels}
      </Bubble>
    )
  }
  if (bubble.kind === 'tools-only') {
    const keys = <BubbleKeys bubble={bubble} renderError={renderError} />
    const hasThinking = bubble.thinking.length > 0
    const hasFolds = folded.length > 0
    if (hasThinking || hasFolds) {
      // A row with no prose but something to say about itself — the thought
      // it started from, the reads it folded — gets a bubble to say it in,
      // laid out as a prose bubble is: reasoning at the head, badges and the
      // time at the foot, keys under the bubble. Badges outside any bubble
      // used to float between two of them, which read as belonging to
      // neither. While nothing has followed the thought yet it is still
      // being written, and the only sign of life until the answer starts.
      const live = bubble.isStreaming && bubble.tools.length === 0 && !hasFolds
      return (
        <Bubble
          variant="assistant"
          position={bubble.position}
          data-bubble-key={bubble.key}
          className="m-message-item__full-bubble"
        >
          <BubbleContent className="m-message-item__full-bubble">
            {hasThinking && (
              <ThinkingRow text={bubble.thinking.join('\n\n')} panelKey={`${bubble.key}:thinking`} isStreaming={live} />
            )}
            {hasFolds && (
              <FoldRow
                folded={folded}
                isOpen={isOpen}
                toggle={toggle}
                at={bubble.createdAt}
                isStreaming={bubble.isStreaming}
              />
            )}
          </BubbleContent>
          {panels}
          {keys}
        </Bubble>
      )
    }
    return (
      <div
        data-slot="bubble"
        data-align="start"
        data-position={bubble.position}
        data-variant="tools-only"
        data-bubble-key={bubble.key}
        className={joinClasses('ui-chat-bubble', 'm-message-item__tools-only', BUBBLE_RUN_GAP)}
      >
        {panels}
        {keys}
      </div>
    )
  }
  const hasKeys = bubble.thinking.length > 0 || bubble.tools.length > 0
  const fullWidth = hasKeys || hasFolds
  return (
    // A bubble with a keyboard takes the column's width, so its keys have
    // room to sit two to a row; one with badges takes it so the time sits at
    // the far edge of the row; one with neither is as wide as what it says.
    <Bubble
      variant="assistant"
      position={bubble.position}
      data-bubble-key={bubble.key}
      className={fullWidth ? 'm-message-item__full-bubble' : undefined}
    >
      <BubbleContent className={fullWidth ? 'm-message-item__full-bubble' : undefined}>
        {header && <MessageGroupHeader>{header}</MessageGroupHeader>}
        {bubble.thinking.length > 0 && (
          // Finished by definition: there is prose under it.
          <ThinkingRow text={bubble.thinking.join('\n\n')} panelKey={`${bubble.key}:thinking`} />
        )}
        <MarkdownContent
          content={revealed.text}
          isStreaming={bubble.isStreaming || revealed.revealing}
          isChannel={isChannel}
          blockId={bubble.key}
          // With badges the time moves out of the last paragraph and on to
          // their row, where it is the right-hand end of the footer.
          trailer={trailer}
        />
        {hasFolds && (
          <FoldRow
            folded={folded}
            isOpen={isOpen}
            toggle={toggle}
            at={bubble.createdAt}
            isStreaming={bubble.isStreaming || revealed.revealing}
          />
        )}
      </BubbleContent>
      {panels}
      <BubbleKeys bubble={bubble} renderError={renderError} />
    </Bubble>
  )
})

export interface AssistantGroupViewProps {
  group: AssistantGroup
  turn: Turn
  /** The row the turn's actions act on: rating, regeneration, deletion. */
  owner: MessageData | null
  /** What the turn's footer copies: its conclusion — see `turnCopyText`. The
   *  right-click menu does not use it; that copies the bubble it was opened on. */
  turnCopyText: string
  /** The run that carries the turn's footer — the last one. */
  showFooter: boolean
  /** What the `working` bubble notes beside its thinking indicator, when retrying. */
  workingLabel?: string | null
  onDelete?: () => void
  onRegenerate?: () => void
  onRate?: (id: string, rating: MessageRating | null) => void
  isChannel?: boolean
  /** A hosted Claude Code session: the assistant answering is not this app's. */
  isHosted?: boolean
  assistantAvatar?: string | null
}

/** The bubble a right-click landed in, read back off the event the way the
 *  sidebar reads its row: one menu for the whole run, aimed by `data-bubble-key`.
 *  A key that is not one of this run's bubbles — a transcript inside a sheet
 *  portalled from here, whose events bubble through React — aims at nothing. */
function bubbleAt(target: EventTarget | null, bubbles: readonly BubbleModel[]): BubbleModel | null {
  if (!(target instanceof Element)) return null
  const key = target.closest('[data-bubble-key]')?.getAttribute('data-bubble-key')
  if (!key) return null
  return bubbles.find((b) => b.key === key) ?? null
}

/**
 * One run of answers from one model: its avatar, its bubbles and, on the
 * last run of a turn, the turn's footer.
 *
 * **Every action says what it acts on, and the menu never mixes the two
 * without saying so.** Copy and "select text" act on the bubble the menu was
 * opened on. Rating, regeneration and deletion cannot: a rating is stored on
 * the row carrying the turn's conclusion, regeneration replaces the turn's
 * first answer, and deletion takes the whole subtree from the question down
 * (messages are a tree, and a lone row cannot be dropped without stranding its
 * tool results). So in the menu those three are labelled as the turn's, under
 * a separator; in the footer, which only appears at the end of a turn, they
 * keep their short names.
 */
export const AssistantGroupView = React.memo(function AssistantGroupView({
  group,
  turn,
  owner,
  turnCopyText,
  showFooter,
  workingLabel = null,
  onDelete,
  onRegenerate,
  onRate,
  isChannel,
  isHosted,
  assistantAvatar,
}: AssistantGroupViewProps) {
  const { t } = useTranslation()
  const menuCopy = useMenuCopy()
  const [selectedText, setSelectedText] = useState('')
  // What the open menu is aimed at: the prose of the bubble it was opened on,
  // or null when that bubble has none (a keyboard, a summary, the avatar).
  const [targetText, setTargetText] = useState<string | null>(null)
  const menuAnchorRef = useRef<HTMLSpanElement>(null)
  const [menuAnchor, setMenuAnchor] = useState<{ x: number; y: number } | null>(null)
  const [showSelectText, setShowSelectText] = useState(false)
  const [openRecordKey, setOpenRecordKey] = useState<string | null>(null)
  const closeRecord = useCallback(() => setOpenRecordKey(null), [])
  const openRecord = useMemo(
    () =>
      openRecordKey
        ? (group.bubbles.find(
            (b): b is Extract<BubbleModel, { kind: 'record' }> => b.kind === 'record' && b.key === openRecordKey,
          ) ?? null)
        : null,
    [group.bubbles, openRecordKey],
  )
  const coarse = isCoarsePointer()
  const renderError = useMemo(
    () => (
      <div data-slot="render-error" className="m-message-item__render-error">
        {t('chat.renderError')}
      </div>
    ),
    [t],
  )

  const { confirm, confirmDialog } = useConfirm()
  const requestDelete = useCallback(async () => {
    if (await confirm({ description: t('confirm.deleteMessage'), confirmLabel: t('common.delete'), tone: 'danger' }))
      onDelete?.()
  }, [confirm, t, onDelete])

  const isStreaming = turn.status === 'streaming'
  const rating = owner?.rating ?? null
  const rate = (value: MessageRating) => owner && onRate?.(owner.id, rating === value ? null : value)
  const canRate = !!onRate && !!owner && !isStreaming
  const canRegenerate = !!onRegenerate && !isStreaming
  const hasTurnActions = canRate || canRegenerate || !!onDelete

  const handleContextMenu = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      if (event.defaultPrevented) return
      const selection = window.getSelection()?.toString()?.trim() ?? ''
      const bubble = bubbleAt(event.target, group.bubbles)
      const text = bubble ? bubbleCopyText(bubble) : null
      // Nothing to offer: leave the menu shut rather than open an empty one.
      if (!selection && text === null && !hasTurnActions) {
        event.preventDefault()
        return
      }
      event.preventDefault()
      setSelectedText(selection)
      setTargetText(text)
      setMenuAnchor({ x: event.clientX, y: event.clientY })
    },
    [group.bubbles, hasTurnActions],
  )

  const hasBubbleActions = !!selectedText || targetText !== null
  // A hosted session is named by its agent; the model id it reports is not a
  // name anyone would recognise. The name goes in the first bubble that has
  // prose to put it above — a run that opens on a bare keyboard has no line
  // to write it on until the answer starts.
  const header = isHosted ? null : group.modelId
  const headerIndex = group.bubbles.findIndex((b) => b.kind === 'text')
  const { hoverProps, isHovered } = useHover({})
  const [isFocusWithin, setFocusWithin] = useState(false)
  const { focusWithinProps } = useFocusWithin({ onFocusWithinChange: setFocusWithin })

  return (
    // The footer is outside the row, below it, and the reason is the avatar:
    // it sits at the bottom of the row, so a footer inside the row — even an
    // invisible one, which it is until hovered — pushed the avatar down to sit
    // beside the footer rather than beside the last bubble. Because the footer
    // sits outside `MessageGroupAssistant`, this wrapper owns hover/focus state
    // so hovering anywhere on the assistant run reveals the footer actions.
    <div
      {...mergeProps(hoverProps, focusWithinProps)}
      data-slot="assistant-group"
      data-hovered={isHovered || undefined}
      data-focus-within={isFocusWithin || undefined}
      className="m-message-item__assistant-wrap"
    >
      <MessageGroupAssistant className="m-message-item__assistant-group" onContextMenu={handleContextMenu}>
        <AssistantAvatar src={assistantAvatar} modelId={group.modelId} hosted={isHosted} />
        <MessageGroupBubbles>
          {group.bubbles.map((bubble, i) => (
            <ErrorBoundary key={bubble.key} fallback={renderError}>
              <AssistantBubble
                bubble={bubble}
                header={i === headerIndex ? header : null}
                workingLabel={workingLabel}
                isChannel={isChannel}
                renderError={renderError}
                onOpenRecord={setOpenRecordKey}
              />
            </ErrorBoundary>
          ))}
        </MessageGroupBubbles>
      </MessageGroupAssistant>
      <span
        ref={menuAnchorRef}
        aria-hidden
        style={{
          position: 'fixed',
          width: 0,
          height: 0,
          pointerEvents: 'none',
          left: menuAnchor?.x ?? 0,
          top: menuAnchor?.y ?? 0,
        }}
      />
      <Popover
        triggerRef={menuAnchorRef}
        isOpen={menuAnchor !== null}
        onOpenChange={(open) => {
          if (!open) setMenuAnchor(null)
        }}
        placement="bottom start"
        offset={0}
      >
        <Menu variant="inline" aria-label={t('contextMenu.messageActions')} onAction={() => setMenuAnchor(null)}>
          {selectedText && (
            <MenuItem
              id="copy-selection"
              textValue={t('contextMenu.copySelection')}
              icon={<Copy />}
              onAction={() => menuCopy(selectedText)}
            >
              {t('contextMenu.copySelection')}
            </MenuItem>
          )}
          {targetText !== null && (
            <MenuItem id="copy" textValue={t('chat.copy')} icon={<Copy />} onAction={() => menuCopy(targetText)}>
              {t('chat.copy')}
            </MenuItem>
          )}
          {coarse && targetText !== null && (
            <MenuItem
              id="select-text"
              textValue={t('contextMenu.selectText')}
              icon={<CursorText />}
              onAction={() => setShowSelectText(true)}
            >
              {t('contextMenu.selectText')}
            </MenuItem>
          )}
          {hasBubbleActions && hasTurnActions && <MenuSeparator />}
          {canRate && (
            <MenuItem
              id="thumbs-up"
              textValue={t('chat.turnAction.thumbsUp')}
              icon={<ThumbsUp className={rating === 1 ? 'm-message-item__rated-up' : undefined} />}
              onAction={() => rate(1)}
            >
              {t('chat.turnAction.thumbsUp')}
            </MenuItem>
          )}
          {canRate && (
            <MenuItem
              id="thumbs-down"
              textValue={t('chat.turnAction.thumbsDown')}
              icon={<ThumbsDown className={rating === -1 ? 'm-message-item__rated-down' : undefined} />}
              onAction={() => rate(-1)}
            >
              {t('chat.turnAction.thumbsDown')}
            </MenuItem>
          )}
          {canRegenerate && (
            <MenuItem
              id="regenerate"
              textValue={t('chat.turnAction.regenerate')}
              icon={<RefreshCw />}
              onAction={onRegenerate}
            >
              {t('chat.turnAction.regenerate')}
            </MenuItem>
          )}
          {onDelete && (canRate || canRegenerate) && <MenuSeparator />}
          {onDelete && (
            <MenuItem
              id="delete"
              textValue={t('chat.turnAction.delete')}
              tone="danger"
              icon={<Bin />}
              onAction={() => void requestDelete()}
            >
              {t('chat.turnAction.delete')}
            </MenuItem>
          )}
        </Menu>
      </Popover>
      {showFooter && (
        // Under the bubbles, indented past the avatar column: the actions
        // alone. Duration, tokens and cost are one press away behind the info
        // action, which is where a new metric goes too.
        <MessageGroupFooter className="m-message-item__assistant-footer">
          <div data-slot="assistant-actions" className="m-message-item__assistant-actions">
            <CopyButton text={turnCopyText} />
            {canRate && (
              <>
                <ActionButton
                  label={t('chat.thumbsUp')}
                  aria-pressed={rating === 1}
                  onClick={() => rate(1)}
                  className={rating === 1 ? 'm-message-item__rated-up' : undefined}
                  icon={ThumbsUp}
                />
                <ActionButton
                  label={t('chat.thumbsDown')}
                  aria-pressed={rating === -1}
                  onClick={() => rate(-1)}
                  className={rating === -1 ? 'm-message-item__rated-down' : undefined}
                  icon={ThumbsDown}
                />
              </>
            )}
            {canRegenerate && <ActionButton label={t('chat.regenerate')} onClick={onRegenerate} icon={RefreshCw} />}
            <TurnInfo
              tokens={turn.tokens}
              usage={turn.usage}
              durationMs={turn.durationMs}
              isStreaming={isStreaming}
              ttftMs={lastRoundTiming(turn)?.ttftMs}
              generationMs={lastRoundTiming(turn)?.generationMs}
              lastRoundOutputTokens={lastRoundTiming(turn)?.outputTokens}
            />
            {onDelete && (
              <ActionButton
                label={t('chat.delete')}
                onClick={requestDelete}
                className="m-message-item__delete-btn"
                icon={Bin}
              />
            )}
          </div>
        </MessageGroupFooter>
      )}
      {openRecord && (
        <WorkRecordDrawer
          steps={openRecord.steps}
          modelId={header}
          onClose={closeRecord}
          renderStep={(step) => (
            <ErrorBoundary key={step.key} fallback={renderError}>
              <AssistantBubble
                bubble={step}
                header={null}
                workingLabel={null}
                isChannel={isChannel}
                renderError={renderError}
              />
            </ErrorBoundary>
          )}
        />
      )}
      {coarse && targetText !== null && (
        <SelectTextModal text={targetText} isOpen={showSelectText} onOpenChange={setShowSelectText} />
      )}
      {confirmDialog}
    </div>
  )
})
