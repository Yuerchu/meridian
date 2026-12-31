import { useEffect, useRef, type RefObject } from 'react'
import { api } from '@/api'
import { blocksOf, type Turn } from '@/lib/turns'
import { useConversationStore } from '@/stores/conversation-store'
import { matchesHotkey, parseHotkey } from './use-hotkey'
import { errorMessage } from '@/lib/error-message'
import { isAskTool } from '@/lib/tool-catalog'

/**
 * The transcript's keyboard shortcuts for answering a pending tool approval.
 *
 * Bare `Enter` approves and `Esc` opens the denial reason box — single-key,
 * one-handed, and only active while the current conversation actually has a
 * waiting Allow/Deny approval (never an `ask_user` form). While an approval is
 * waiting, the chat composer is disabled so typing cannot collide with `Enter`,
 * and a short cooldown (`APPROVAL_HOTKEY_DELAY_MS`) after the approval appears
 * or after recent typing prevents an in-flight `Enter` meant to send a message
 * from approving a command that just popped up.
 */
export const APPROVE_HOTKEY = 'enter'
export const DENY_HOTKEY = 'escape'
export const APPROVAL_HOTKEY_DELAY_MS = 400

const APPROVE_SPEC = parseHotkey(APPROVE_HOTKEY)!
const DENY_SPEC = parseHotkey(DENY_HOTKEY)!

const INTERACTIVE_SELECTOR =
  'button, a[href], summary, [role="button"], [role="link"], [role="menuitem"], [role="option"], [role="radio"], [role="checkbox"], [role="switch"], [role="tab"], [role="treeitem"], [role="row"]'

/**
 * The one question a shortcut may answer.
 *
 * Scanned from the tail of the transcript, stopping at the first turn that has
 * an answer in it — a question the user typed *after* a call was asked about
 * ends that call's claim on the keyboard, and a turn with nothing in it yet (a
 * queued prompt) is stepped over rather than stopped at. Within that turn, the
 * last unanswered call wins, which with calls dispatched one at a time is also
 * the only one. A delegated run's question counts through its `nested_approval`,
 * the way its key does.
 *
 * Excludes `ask_user` forms, which take structured answers rather than
 * Allow/Deny decisions.
 *
 * Never read off the attention queue. That holds questions from every
 * conversation, and a shortcut pressed while reading one must not answer a
 * question asked in another.
 */
export function targetApproval(turns: Turn[]): { approvalId: string } | null {
  const found = locateTargetApproval(turns, false)
  return found && { approvalId: found.approvalId }
}

/**
 * The turn holding the conversation's waiting question — what "go to the card"
 * in the header's inbox scrolls to. Includes `ask_user` forms too so jumping
 * from the inbox lands on any waiting card.
 */
export function targetApprovalTurnId(turns: Turn[]): string | null {
  return locateTargetApproval(turns, true)?.turnId ?? null
}

function locateTargetApproval(turns: Turn[], includeAsk: boolean): { approvalId: string; turnId: string } | null {
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i]
    if (turn.assistantMessages.length === 0) continue
    for (let m = turn.assistantMessages.length - 1; m >= 0; m--) {
      const blocks = blocksOf(turn.assistantMessages[m])
      for (let b = blocks.length - 1; b >= 0; b--) {
        const block = blocks[b]
        if (block.type !== 'tool_call') continue
        const call = block.data
        if (call.nested_approval) {
          if (!includeAsk && isAskTool(call.nested_approval.tool_name)) continue
          return { approvalId: call.nested_approval.approval_id, turnId: turn.id }
        }
        if (call.status === 'pending' && call.approval_id) {
          if (!includeAsk && isAskTool(call.tool_name)) continue
          return { approvalId: call.approval_id, turnId: turn.id }
        }
      }
    }
    return null
  }
  return null
}

/** Whether the transcript is behind something — settings, a review — and the
 *  shortcuts should stay out of the way. The shell marks it `inert`. */
function transcriptIsInert(containerRef?: RefObject<HTMLElement | null>): boolean {
  if (containerRef?.current) {
    return containerRef.current.closest('[inert]') != null
  }
  const viewport = document.querySelector('[data-slot="message-scroller-viewport"]')
  return viewport?.closest('[inert]') != null
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
}

function isInteractiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return target.closest(INTERACTIVE_SELECTOR) !== null
}

function overlayIsOpen(): boolean {
  const candidates = document.querySelectorAll<HTMLElement>(
    '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]',
  )
  for (const el of candidates) {
    if (typeof el.checkVisibility !== 'function' || el.checkVisibility()) return true
  }
  return false
}

export function useTranscriptHotkeys(
  turns: Turn[],
  enabled = true,
  containerRef?: RefObject<HTMLElement | null>,
): void {
  const target = targetApproval(turns)
  const targetId = enabled ? (target?.approvalId ?? null) : null

  // Tracks the latest typing activity anywhere in an editable field so an
  // in-flight Enter right as an approval pops up (and disables the composer)
  // is ignored during the grace window.
  const lastTypedAtRef = useRef(Number.NEGATIVE_INFINITY)
  useEffect(() => {
    const onTypingKeyDown = (event: KeyboardEvent) => {
      if (isTypingTarget(event.target)) {
        lastTypedAtRef.current = performance.now()
      }
    }
    window.addEventListener('keydown', onTypingKeyDown, true)
    return () => window.removeEventListener('keydown', onTypingKeyDown, true)
  }, [])

  // Each new approval (including one already waiting when switching into a
  // conversation) gets a fresh cooldown before `Enter` can approve it.
  const armedAtRef = useRef(Number.NEGATIVE_INFINITY)
  useEffect(() => {
    armedAtRef.current = targetId ? performance.now() + APPROVAL_HOTKEY_DELAY_MS : Number.NEGATIVE_INFINITY
  }, [targetId])

  useEffect(() => {
    if (!targetId) return

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.repeat) return
      if (transcriptIsInert(containerRef) || overlayIsOpen()) return
      if (isTypingTarget(event.target)) return

      if (matchesHotkey(event, APPROVE_SPEC)) {
        if (isInteractiveTarget(event.target)) return
        const now = performance.now()
        if (now < armedAtRef.current || now - lastTypedAtRef.current < APPROVAL_HOTKEY_DELAY_MS) return
        event.preventDefault()
        const { retireAnsweredApproval, markApprovalOrphaned } = useConversationStore.getState()
        api.approvals.submitDecision({ approval_id: targetId, decision: { kind: 'approve' } }).then(
          () => retireAnsweredApproval(targetId),
          (err: unknown) => markApprovalOrphaned(targetId, errorMessage(err)),
        )
        return
      }

      if (matchesHotkey(event, DENY_SPEC)) {
        event.preventDefault()
        useConversationStore.getState().requestDeny(targetId)
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [containerRef, targetId])
}
