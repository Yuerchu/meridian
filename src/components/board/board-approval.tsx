// Compact native approval & question UI for board cards (Plan A).
//
// Short commands and read-only calls decide right inside the card with a flat
// inset well and compact `sm` buttons — no nested ToolCallBlock card chrome
// and no non-functional transcript hotkey hints. Complex diffs, multi-question
// forms (`ask_user` / elicitation), and long or multi-argument calls show a
// tight summary and open the full `ToolCallBlock` in a centered `Dialog`.
import './board-approval.css'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowRight, Check, ShieldCheck, TriangleAlert, X } from '@keyline-icons/react/two-tone'

import { api } from '@/api'
import {
  ToolCallBlock,
  escalationAllowKey,
  escalationPromptKey,
  identifyingArg,
  toolDescription,
  toolLabel,
} from '@/components/chat/tool-call-block'
import { CopyButton } from '@/components/ui/copy-button'
import { Badge } from '@/components/yuerchu-ui/components/badge/badge'
import { Button } from '@/components/yuerchu-ui/components/button/button'
import { Dialog } from '@/components/yuerchu-ui/components/dialog/dialog'
import { Spinner } from '@/components/yuerchu-ui/components/spinner/spinner'
import { TextField } from '@/components/yuerchu-ui/components/text-field/text-field'
import { attentionArgs, fitsInline } from '@/components/layout/approval-queue'
import { TranscriptConversationProvider } from '@/hooks/use-transcript-conversation'
import { errorMessage } from '@/lib/error-message'
import { toolUi } from '@/lib/tool-catalog'
import { agentFileDiffs } from '@/lib/tool-diffs'
import { titleIfTruncated } from '@/lib/truncation'
import { useConversationStore, type AttentionItem } from '@/stores/conversation-store'
import type { ToolCallDisplay } from '@/types'

const COMMAND_EXTRA_KEYS = new Set(['cwd', 'workdir', 'timeout', 'timeout_ms'])

interface DiffSummary {
  paths: string[]
  added: number
  removed: number
}

function summarizeDiff(call: ToolCallDisplay | null, fallbackPath: string | null): DiffSummary {
  if (call?.diffs && call.diffs.length > 0) {
    const files = agentFileDiffs(call.diffs)
    let added = 0
    let removed = 0
    for (const file of files) {
      for (const line of file.lines) {
        if (line.kind === 'add') added += 1
        else if (line.kind === 'remove') removed += 1
      }
    }
    return { paths: files.map((f) => f.path), added, removed }
  }
  return { paths: fallbackPath ? [fallbackPath] : [], added: 0, removed: 0 }
}

function summarizeAsk(args: Record<string, unknown>, fallback: string): { preview: string; count: number } {
  if (Array.isArray(args.questions) && args.questions.length > 0) {
    const first = args.questions[0]
    const firstText =
      first && typeof first === 'object' && typeof (first as { question?: unknown }).question === 'string'
        ? (first as { question: string }).question.trim()
        : ''
    return { preview: firstText || fallback, count: args.questions.length }
  }
  if (typeof args.message === 'string' && args.message.trim()) {
    return { preview: args.message.trim(), count: 1 }
  }
  if (typeof args.prompt === 'string' && args.prompt.trim()) {
    return { preview: args.prompt.trim(), count: 1 }
  }
  return { preview: fallback, count: 1 }
}

function shortPath(path: string): string {
  const parts = path.replace(/\\/g, '/').split('/').filter(Boolean)
  if (parts.length <= 2) return path
  return `…/${parts.slice(-2).join('/')}`
}

export interface BoardApprovalProps {
  item: AttentionItem
  call: ToolCallDisplay | null
  /** Optional label when the approval belongs to a review sub-agent thread (e.g. "终审 G1"). */
  sourceLabel?: string | null
  onInspectInDialog: () => void
  onOpenPlanReview: (reviewId: string) => void
}

export function BoardApproval({ item, call, sourceLabel, onInspectInDialog, onOpenPlanReview }: BoardApprovalProps) {
  const { t } = useTranslation()
  const retireAnswered = useConversationStore((s) => s.retireAnsweredApproval)
  const markOrphaned = useConversationStore((s) => s.markApprovalOrphaned)
  const [ui, setUi] = useState<'idle' | 'feedback' | 'sent'>('idle')
  const [feedback, setFeedback] = useState('')

  useEffect(() => {
    setUi('idle')
    setFeedback('')
  }, [item.approvalId])

  const sourceBadge = sourceLabel ? (
    <Badge size="sm" tone="accent">
      {sourceLabel}
    </Badge>
  ) : null

  if (item.kind === 'plan_review') {
    return (
      <div data-slot="board-approval" data-kind="plan_review" className="m-board-approval">
        <div className="m-board-approval__inset">
          {sourceBadge && <div className="m-board-approval__head">{sourceBadge}</div>}
          <span className="m-board-approval__text">{t('chat.plan.reviewReady')}</span>
        </div>
        <div className="m-board-approval__actions">
          <Button size="sm" iconRight={<ArrowRight />} onPress={() => onOpenPlanReview(item.reviewId)}>
            {t('chat.plan.review')}
          </Button>
        </div>
      </div>
    )
  }

  const args = attentionArgs(item)
  const label = toolLabel(t, item.toolName)
  const identifying = identifyingArg(item.toolName, args)
  const description = toolDescription(args)

  if (item.kind === 'ask') {
    const ask = summarizeAsk(args, identifying?.value ?? label)
    return (
      <div data-slot="board-approval" data-kind="ask" className="m-board-approval">
        <div className="m-board-approval__inset">
          <div className="m-board-approval__head">
            {sourceBadge}
            <span className="m-board-approval__tool">{label}</span>
            {ask.count > 1 && (
              <span className="m-board-approval__hint">{t('board.approval.questionCount', { count: ask.count })}</span>
            )}
          </div>
          <span onPointerEnter={titleIfTruncated} className="m-board-approval__preview">
            {ask.preview}
          </span>
        </div>
        <div className="m-board-approval__actions">
          <Button size="sm" iconRight={<ArrowRight />} onPress={onInspectInDialog}>
            {t('chat.approvalNotification.answer')}
          </Button>
        </div>
      </div>
    )
  }

  const spec = toolUi(item.toolName)
  const isDiff = spec?.args === 'diff' || (call?.diffs?.length ?? 0) > 0
  const isCommand = spec?.args === 'command'
  const acpEscalation = call?.acp_escalation ?? null
  const retry = item.retry

  const escalationNotice = retry ? (
    <div className="m-board-approval__notice">
      <TriangleAlert aria-hidden className="m-board-approval__notice-icon" />
      <span>{t(escalationPromptKey(retry.kind))}</span>
    </div>
  ) : acpEscalation ? (
    <div className="m-board-approval__notice">
      <ShieldCheck aria-hidden className="m-board-approval__notice-icon" />
      <span>
        {t('chat.tool.acpAutoReviewEscalated')}
        {acpEscalation.reason ? ` — ${acpEscalation.reason}` : ''}
      </span>
    </div>
  ) : null

  if (isDiff) {
    const diff = summarizeDiff(call, identifying?.value ?? null)
    const primaryPath = diff.paths[0] ? shortPath(diff.paths[0]) : null
    return (
      <div data-slot="board-approval" data-kind="diff" className="m-board-approval">
        <div className="m-board-approval__inset">
          <div className="m-board-approval__head">
            {sourceBadge}
            <span className="m-board-approval__tool">{label}</span>
            {diff.paths.length > 1 && (
              <span className="m-board-approval__hint">
                {t('board.approval.fileCount', { count: diff.paths.length })}
              </span>
            )}
            {(diff.added > 0 || diff.removed > 0) && (
              <span className="m-board-approval__diff-stats">
                {diff.added > 0 && <span className="m-board-approval__diff-add">+{diff.added}</span>}
                {diff.removed > 0 && <span className="m-board-approval__diff-del">-{diff.removed}</span>}
              </span>
            )}
          </div>
          {primaryPath && (
            <span onPointerEnter={titleIfTruncated} className="m-board-approval__code">
              {primaryPath}
            </span>
          )}
          {description && (
            <span onPointerEnter={titleIfTruncated} className="m-board-approval__desc">
              {description}
            </span>
          )}
          {escalationNotice}
        </div>
        <div className="m-board-approval__actions">
          <Button size="sm" iconRight={<ArrowRight />} onPress={onInspectInDialog}>
            {t('board.approval.reviewInDrawer')}
          </Button>
        </div>
      </div>
    )
  }

  // Decide whether this call can safely and cleanly be approved right inside
  // the card: every non-null argument must be shown and fit without clipping.
  const scopeKeys = new Set<string>(spec?.readOnly ?? [])
  if (isCommand) {
    for (const key of COMMAND_EXTRA_KEYS) scopeKeys.add(key)
  }
  const scopeArgs: Array<{ key: string; value: string }> = []
  for (const key of scopeKeys) {
    const val = args[key]
    if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
      scopeArgs.push({ key, value: String(val) })
    }
  }
  const shownScope = new Set(scopeArgs.map((s) => s.key))
  const hasHiddenArgs =
    identifying === null ||
    identifying.key === null ||
    Object.entries(args).some(
      ([key, value]) =>
        key !== identifying.key &&
        !shownScope.has(key) &&
        !(key === 'description' && typeof value === 'string') &&
        value !== null &&
        value !== undefined,
    )
  const fits =
    fitsInline(identifying?.value ?? null) &&
    fitsInline(description) &&
    fitsInline(scopeArgs.length === 0 ? null : scopeArgs.map((a) => `${a.key} ${a.value}`).join('\n'))
  const inlineDecidable = !hasHiddenArgs && fits && identifying !== null

  if (!inlineDecidable) {
    return (
      <div data-slot="board-approval" data-kind="dialog" className="m-board-approval">
        <div className="m-board-approval__inset">
          <div className="m-board-approval__head">
            {sourceBadge}
            <span className="m-board-approval__tool">{label}</span>
            {description && (
              <span onPointerEnter={titleIfTruncated} className="m-board-approval__desc">
                {description}
              </span>
            )}
          </div>
          {identifying?.value && (
            <span onPointerEnter={titleIfTruncated} data-clamped="" className="m-board-approval__code">
              {identifying.value}
            </span>
          )}
          {escalationNotice}
        </div>
        <div className="m-board-approval__actions">
          <Button size="sm" iconRight={<ArrowRight />} onPress={onInspectInDialog}>
            {t('board.approval.reviewInDrawer')}
          </Button>
        </div>
      </div>
    )
  }

  const decide = (send: () => Promise<void>) => {
    const previous = ui
    setUi('sent')
    send().then(
      () => retireAnswered(item.approvalId),
      (err: unknown) => {
        setUi(previous)
        markOrphaned(item.approvalId, errorMessage(err))
      },
    )
  }

  const deny = () =>
    decide(() =>
      api.approvals.submitDecision({
        approval_id: item.approvalId,
        decision: { kind: 'deny', reason: feedback.trim() || null },
      }),
    )

  return (
    <div data-slot="board-approval" data-kind="inline" className="m-board-approval">
      <div className="m-board-approval__inset">
        <div className="m-board-approval__head">
          {sourceBadge}
          <span className="m-board-approval__tool">{label}</span>
          {description && (
            <span onPointerEnter={titleIfTruncated} className="m-board-approval__desc">
              {description}
            </span>
          )}
          {isCommand && (
            <span className="m-board-approval__copy">
              <CopyButton text={identifying.value} />
            </span>
          )}
        </div>
        <code className="m-board-approval__code">{identifying.value}</code>
        {scopeArgs.length > 0 && (
          <div className="m-board-approval__scope">
            {scopeArgs.map((arg) => (
              <span key={arg.key} className="m-board-approval__scope-item">
                <span className="m-board-approval__scope-key">{arg.key}</span> {arg.value}
              </span>
            ))}
          </div>
        )}
        {escalationNotice}
      </div>

      {ui === 'sent' ? (
        <div className="m-board-approval__sent">
          <Spinner size="sm" />
          <span>{t('chat.tool.running')}</span>
        </div>
      ) : ui === 'feedback' ? (
        <div className="m-board-approval__feedback">
          <TextField
            name="board-approval-denial-reason"
            autoComplete="off"
            aria-label={t('chat.tool.denyReason')}
            value={feedback}
            onChange={setFeedback}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return
              if (e.key === 'Enter') deny()
              else if (e.key === 'Escape') {
                e.preventDefault()
                setUi('idle')
              }
            }}
            placeholder={t('chat.tool.denyReasonPlaceholder')}
            autoFocus
          />
          <div className="m-board-approval__actions">
            <Button size="sm" variant="secondary" onPress={() => setUi('idle')}>
              {t('chat.tool.cancel')}
            </Button>
            <Button size="sm" variant="destructive" icon={<X />} onPress={deny}>
              {feedback.trim() ? t('chat.tool.denyWithReason') : t('chat.tool.deny')}
            </Button>
          </div>
        </div>
      ) : (
        <div className="m-board-approval__actions">
          <Button size="sm" variant="destructive" icon={<X />} onPress={() => setUi('feedback')}>
            {t('chat.tool.deny')}
          </Button>
          <Button
            size="sm"
            variant="primary"
            icon={<Check />}
            onPress={() =>
              decide(() =>
                api.approvals.submitDecision({ approval_id: item.approvalId, decision: { kind: 'approve' } }),
              )
            }
          >
            {retry ? t(escalationAllowKey(retry.kind)) : t('chat.tool.allow')}
          </Button>
        </div>
      )}
    </div>
  )
}

export interface BoardApprovalDialogProps {
  taskTitle: string
  conversationId: string
  approvalId: string
  onClose: () => void
}

export function BoardApprovalDialog({ taskTitle, conversationId, approvalId, onClose }: BoardApprovalDialogProps) {
  const { t } = useTranslation()
  const stillPending = useConversationStore((s) => Boolean(s.attention[approvalId]))
  const loadMessages = useConversationStore((s) => s.loadMessages)
  const watchSession = useConversationStore((s) => s.watchSession)
  const call = useConversationStore((s) => {
    const messages = s.sessions[conversationId]?.messages
    if (!messages) return null
    for (let i = messages.length - 1; i >= 0; i--) {
      for (const block of messages[i]._blocks ?? []) {
        if (block.type === 'tool_call' && block.data.approval_id === approvalId) return block.data
      }
    }
    return null
  })

  useEffect(() => watchSession(conversationId), [conversationId, watchSession])

  useEffect(() => {
    if (stillPending && !call) {
      void loadMessages(conversationId)
    }
  }, [stillPending, call, conversationId, loadMessages])

  useEffect(() => {
    if (!stillPending) onClose()
  }, [stillPending, onClose])

  return (
    <Dialog
      isOpen={stillPending}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      size="lg"
      className="m-board-approval-dialog"
      heading={t('board.approval.drawerHeading', { title: taskTitle })}
    >
      <TranscriptConversationProvider value={conversationId}>
        {call ? <ToolCallBlock data={call} /> : <span className="m-board-card__note">{t('board.card.notLoaded')}</span>}
      </TranscriptConversationProvider>
    </Dialog>
  )
}
