import { isAskTool } from '@/lib/tool-catalog'
import { create } from 'zustand'
import { produce } from 'immer'
import { api } from '@/api'
import { parseTodoArgs, toDrafts, type TodoArgs } from '@/components/chat/todo-list'
import { planReviewToolStatus } from '@/lib/plan-review-status'
import { parseJsonText, requireExactKeys, requireKnownKeys, requireRecord } from '@/lib/strict-json'
import type {
  AcpApprovalEscalation,
  ApprovalEscalation,
  ApprovalRetry,
  AutoReviewVerdictInfoResponse,
  BranchPointInfoResponse,
  UserCommandResultResponse,
  ConversationInfoResponse,
  MessageInfoResponse,
  MessageViewModel,
  PendingApprovalInfoResponse,
  PlanReviewSummaryInfoResponse,
  ProjectInfoResponse,
  ContentBlock,
  OpenAIToolCall,
  SubAgentKind,
  SubAgentRunInfoResponse,
  AcpSessionNoticeInfoResponse,
  ToolCallDiffInfoResponse,
  TodoInfoResponse,
  ToolCallDisplay,
  ToolMediaResponse,
  TurnInfoResponse,
  TurnTrigger,
} from '@/types'
import { requireAcpSessionNotice, requireToolCallDiffs, requireToolMedia } from '@/lib/chat-stream-event'
import { mergeAcpNotice } from '@/lib/acp-notices'
import { TURN_TRIGGERS } from '@/lib/turn-trigger'
import { usePlanReviewStore, type PlanReviewEventInfo } from '@/stores/plan-review-store'

/**
 * Read a checklist out of an `update_todos` call. A list whose steps are all
 * done has already been archived on the backend, so it stops being the active
 * one here too.
 */
function readTodoArgs(args: string): TodoArgs | null {
  const parsed = requireRecord(parseJsonText(args, 'update_todos arguments'), 'update_todos arguments')
  const todoArgs = parseTodoArgs(parsed)
  if (!todoArgs) throw new Error('update_todos arguments do not match the TodoArgs contract')
  return todoArgs.todos.every((t) => t.status === 'completed') ? null : todoArgs
}

/** The calls a finished assistant row records having made, or `null` while it
 *  is still being written. */
function storedCalls(column: unknown[] | null | undefined): OpenAIToolCall[] | null {
  if (column == null) return null
  if (!Array.isArray(column)) throw new Error('message.tool_calls must be an array')
  return column.map((value, index) => {
    const call = requireExactKeys(value, ['id', 'type', 'function'], `message.tool_calls[${index}]`)
    const fn = requireExactKeys(call.function, ['name', 'arguments'], `message.tool_calls[${index}].function`)
    if (
      typeof call.id !== 'string' ||
      !call.id ||
      call.type !== 'function' ||
      typeof fn.name !== 'string' ||
      !fn.name ||
      typeof fn.arguments !== 'string'
    )
      throw new Error(`message.tool_calls[${index}] has invalid field types`)
    // Not parsed here. A stream cut mid-argument leaves a fragment on the row,
    // and the transcript still has to open; the card shows what was recorded
    // and the turn record says the call never completed.
    return { id: call.id, type: 'function', function: { name: fn.name, arguments: fn.arguments } }
  })
}

const AUTO_REVIEW_OUTCOMES = new Set(['allow', 'deny', 'unreadable'])
const AUTO_REVIEW_RISKS = new Set(['low', 'medium', 'high', 'critical'])
const AUTO_REVIEW_AUTHORIZATIONS = new Set(['unknown', 'low', 'medium', 'high'])
const AUTO_REVIEW_STAGES = new Set(['quick', 'investigate'])

function autoReviewVerdict(value: unknown, label: string): AutoReviewVerdictInfoResponse {
  const verdict = requireExactKeys(
    value,
    ['outcome', 'risk', 'authorization', 'rationale', 'stage', 'model', 'evidence'],
    label,
  )
  if (typeof verdict.outcome !== 'string' || !AUTO_REVIEW_OUTCOMES.has(verdict.outcome)) {
    throw new Error(`${label}.outcome is unknown`)
  }
  if (verdict.risk !== null && (typeof verdict.risk !== 'string' || !AUTO_REVIEW_RISKS.has(verdict.risk))) {
    throw new Error(`${label}.risk is unknown`)
  }
  if (
    verdict.authorization !== null &&
    (typeof verdict.authorization !== 'string' || !AUTO_REVIEW_AUTHORIZATIONS.has(verdict.authorization))
  )
    throw new Error(`${label}.authorization is unknown`)
  if (verdict.stage !== null && (typeof verdict.stage !== 'string' || !AUTO_REVIEW_STAGES.has(verdict.stage))) {
    throw new Error(`${label}.stage is unknown`)
  }
  for (const field of ['rationale', 'model'] as const) {
    if (verdict[field] !== null && typeof verdict[field] !== 'string') {
      throw new Error(`${label}.${field} must be a string or null`)
    }
  }
  if (!Array.isArray(verdict.evidence)) throw new Error(`${label}.evidence must be an array`)
  verdict.evidence.forEach((value, index) => {
    const evidence = requireExactKeys(value, ['tool', 'arguments'], `${label}.evidence[${index}]`)
    if (typeof evidence.tool !== 'string' || typeof evidence.arguments !== 'string') {
      throw new Error(`${label}.evidence[${index}] has invalid field types`)
    }
  })
  return verdict as unknown as AutoReviewVerdictInfoResponse
}

/**
 * Group the tool rows under the assistant message they answered.
 *
 * Scoped to the rows between one assistant message and the next assistant or
 * user message, rather than searched across the whole transcript. Provider call
 * ids are not unique — some OpenAI-compatible gateways restart at `"0"` every
 * request — so a transcript-wide lookup lets a later, still-unanswered call
 * match an earlier round's result and read as completed. That is the same
 * disappearing-approval-card bug wearing a different hat.
 */
function toolRowsByAssistant(msgs: MessageInfoResponse[]): Map<string, MessageInfoResponse[]> {
  const out = new Map<string, MessageInfoResponse[]>()
  let current: string | null = null
  for (const m of msgs) {
    if (m.role === 'assistant') {
      current = m.id
      out.set(m.id, [])
    } else if (m.role === 'user') {
      current = null
    } else if (m.role === 'tool' && current) {
      out.get(current)?.push(m)
    }
  }
  return out
}

/**
 * Approvals under the two things that place a card: which assistant row asked,
 * and which call within it.
 *
 * Nested rather than keyed on the two ids joined together. Both are opaque —
 * the call id arrives straight off the wire — so any separator chosen for a
 * composite key is one some provider is free to put inside an id.
 */
type ApprovalIndex = Map<string, Map<string, PendingApprovalInfoResponse[]>>

/** `bubbled` picks which call id places the card.
 *
 * A delegated run's approval names two: the tool it wants to run, which lives
 * in the sub-agent's conversation, and the `run_agent` call it hangs under
 * here. Indexing it by the former would look for a call this row never made. */
function indexApprovals(pending: PendingApprovalInfoResponse[], nested: boolean): ApprovalIndex {
  const out: ApprovalIndex = new Map()
  for (const p of pending) {
    const key = nested ? p.parent_call_id : p.provider_call_id
    if (nested !== (p.parent_call_id !== null) || !key) continue
    let byCall = out.get(p.assistant_message_id)
    if (!byCall) {
      byCall = new Map()
      out.set(p.assistant_message_id, byCall)
    }
    const bucket = byCall.get(key)
    if (bucket) bucket.push(p)
    else byCall.set(key, [p])
  }
  return out
}

/** The delegated runs of one conversation, under the call that started each. */
function indexRuns(runs: SubAgentRunInfoResponse[]): Map<string, Map<string, SubAgentRunInfoResponse>> {
  const out = new Map<string, Map<string, SubAgentRunInfoResponse>>()
  for (const r of runs) {
    // Both halves or nothing: a run that cannot say which call made it has no
    // card to attach to, and guessing by call id alone puts a second delegation
    // on the first one's card.
    if (!r.spawned_by_message_id || !r.spawned_by_call_id) continue
    let byCall = out.get(r.spawned_by_message_id)
    if (!byCall) {
      byCall = new Map()
      out.set(r.spawned_by_message_id, byCall)
    }
    byCall.set(r.spawned_by_call_id, r)
  }
  return out
}

function indexPlanReviews(
  reviews: PlanReviewSummaryInfoResponse[],
): Map<string, Map<string, PlanReviewSummaryInfoResponse>> {
  const out = new Map<string, Map<string, PlanReviewSummaryInfoResponse>>()
  for (const review of reviews) {
    let byCall = out.get(review.assistant_message_id)
    if (!byCall) {
      byCall = new Map()
      out.set(review.assistant_message_id, byCall)
    }
    byCall.set(review.provider_call_id, review)
  }
  return out
}

/** How a tool row says it went. Null is every row written before the column
 *  existed, and every one of those claimed success. */
function outcomeOf(toolMsg: MessageInfoResponse): ToolCallDisplay['status'] {
  switch (toolMsg.tool_outcome) {
    case null:
    case undefined:
    case 'success':
      return 'completed'
    case 'denied':
      return 'denied'
    case 'error':
      return 'error'
    default:
      throw new Error(`unknown message.tool_outcome: ${String(toolMsg.tool_outcome)}`)
  }
}

/** The ways a turn can have reached an ending. */
const ENDED = new Set(['done', 'cancelled', 'failed', 'interrupted'])
const TURN_STATUSES = new Set(['running', 'waiting_review', ...ENDED])
const TURN_PHASES = new Set(['streaming', 'awaiting_approval', 'running_tool', 'compacting'])
const MESSAGE_ROLES = new Set(['user', 'assistant', 'tool', 'context'])
const MESSAGE_SOURCES = new Set(['voice', 'shell'])
const TOOL_OUTCOMES = new Set(['success', 'denied', 'error'])
const SUB_AGENT_KINDS = new Set<SubAgentKind>(['explore', 'agent'])

const MESSAGE_RESPONSE_KEYS = [
  'id',
  'conversation_id',
  'role',
  'content',
  'provider_id',
  'model_id',
  'input_tokens',
  'output_tokens',
  'cache_read_tokens',
  'cache_write_tokens',
  'provider_name',
  'tool_calls',
  'tool_call_id',
  'sort_order',
  'created_at',
  'reasoning_content',
  'rating',
  'is_compact_summary',
  'sender_id',
  'parent_id',
  'compact_anchor_id',
  'source',
  'turn_id',
  'tool_outcome',
  'auto_review',
  'tool_diffs',
  'context_items',
  'tool_media',
  'ttft_ms',
  'generation_ms',
] as const

function requireNullableString(value: unknown, label: string): void {
  if (value !== null && typeof value !== 'string') throw new Error(`${label} must be a string or null`)
}

function requireNullableNonNegativeInteger(value: unknown, label: string): void {
  if (value !== null && (!Number.isInteger(value) || (value as number) < 0)) {
    throw new Error(`${label} must be a non-negative integer or null`)
  }
}

function validateContextItems(message: MessageInfoResponse): void {
  if (!Array.isArray(message.context_items)) throw new Error('message.context_items must be an array')
  if (message.context_items.length > 0 && message.role !== 'user') {
    throw new Error('only user messages may carry context_items')
  }
  message.context_items.forEach((value, index) => {
    const item = requireExactKeys(
      value,
      [
        'id',
        'position',
        'kind',
        'display_path',
        'line_start',
        'line_end',
        'byte_count',
        'line_count',
        'token_count',
        'truncated',
      ],
      `message.context_items[${index}]`,
    )
    if (typeof item.id !== 'string' || !item.id) throw new Error(`message.context_items[${index}].id is invalid`)
    if (item.position !== index) throw new Error(`message.context_items[${index}].position is not contiguous`)
    if (!['project_file', 'project_directory', 'shell_output', 'conversation'].includes(String(item.kind))) {
      throw new Error(`message.context_items[${index}].kind is unknown`)
    }
    requireNullableString(item.display_path, `message.context_items[${index}].display_path`)
    for (const field of ['line_start', 'line_end'] as const) {
      requireNullableNonNegativeInteger(item[field], `message.context_items[${index}].${field}`)
      if (typeof item[field] === 'number' && item[field] <= 0) {
        throw new Error(`message.context_items[${index}].${field} must be positive`)
      }
    }
    for (const field of ['byte_count', 'line_count', 'token_count'] as const) {
      requireNullableNonNegativeInteger(item[field], `message.context_items[${index}].${field}`)
      if (item[field] === null) throw new Error(`message.context_items[${index}].${field} is required`)
    }
    if (typeof item.truncated !== 'boolean')
      throw new Error(`message.context_items[${index}].truncated must be boolean`)
    if (item.kind === 'shell_output') {
      if (item.display_path !== null || item.line_start !== null || item.line_end !== null) {
        throw new Error(`message.context_items[${index}] shell output has file metadata`)
      }
    } else if (typeof item.display_path !== 'string' || !item.display_path) {
      // For a conversation item, `display_path` carries the thread's title.
      throw new Error(`message.context_items[${index}].display_path is required`)
    } else if (item.kind === 'conversation' && (item.line_start !== null || item.line_end !== null)) {
      throw new Error(`message.context_items[${index}] conversation reference has a line range`)
    } else if (item.kind === 'project_directory' && (item.line_start !== null || item.line_end !== null)) {
      throw new Error(`message.context_items[${index}] project directory has a line range`)
    } else if ((item.line_start === null) !== (item.line_end === null)) {
      throw new Error(`message.context_items[${index}] has a partial line range`)
    } else if (
      typeof item.line_start === 'number' &&
      typeof item.line_end === 'number' &&
      item.line_end < item.line_start
    ) {
      throw new Error(`message.context_items[${index}] has an invalid line range`)
    }
  })
}

function validateSnapshotContracts(
  messages: MessageInfoResponse[],
  turns: TurnInfoResponse[],
  runs: SubAgentRunInfoResponse[],
): void {
  for (const message of messages) {
    requireKnownKeys(message, MESSAGE_RESPONSE_KEYS, 'message')
    for (const key of MESSAGE_RESPONSE_KEYS) {
      if (!Object.prototype.hasOwnProperty.call(message, key)) {
        throw new Error(`message.${key} is required`)
      }
    }
    if (
      typeof message.id !== 'string' ||
      !message.id ||
      typeof message.conversation_id !== 'string' ||
      !message.conversation_id ||
      typeof message.content !== 'string'
    ) {
      throw new Error('message has invalid required string fields')
    }
    if (!MESSAGE_ROLES.has(message.role)) throw new Error(`unknown message role: ${String(message.role)}`)
    if (typeof message.is_compact_summary !== 'boolean') {
      throw new Error(`message.is_compact_summary must be boolean`)
    }
    for (const field of [
      'provider_id',
      'model_id',
      'provider_name',
      'tool_call_id',
      'reasoning_content',
      'parent_id',
      'compact_anchor_id',
      'turn_id',
    ] as const) {
      requireNullableString(message[field], `message.${field}`)
    }
    for (const field of [
      'input_tokens',
      'output_tokens',
      'cache_read_tokens',
      'cache_write_tokens',
      'ttft_ms',
      'generation_ms',
    ] as const) {
      requireNullableNonNegativeInteger(message[field], `message.${field}`)
    }
    if (!Number.isInteger(message.sort_order) || !Number.isFinite(message.created_at)) {
      throw new Error('message has invalid ordering metadata')
    }
    if (message.sender_id !== null && !Number.isSafeInteger(message.sender_id)) {
      throw new Error('message.sender_id must be a safe integer or null')
    }
    if (message.source !== null && !MESSAGE_SOURCES.has(message.source)) {
      throw new Error(`unknown message source: ${String(message.source)}`)
    }
    if (message.source !== null && message.role !== 'user') throw new Error('only user messages may have a source')
    if (message.rating !== null && message.rating !== -1 && message.rating !== 1) {
      throw new Error('message.rating must be -1, 1, or null')
    }
    if (message.rating !== null && message.role !== 'assistant') {
      throw new Error('only assistant messages may have a rating')
    }
    if (message.tool_outcome !== null && !TOOL_OUTCOMES.has(message.tool_outcome)) {
      throw new Error(`unknown message.tool_outcome: ${String(message.tool_outcome)}`)
    }
    if (message.role === 'tool') {
      if (!message.tool_call_id) throw new Error('tool message is missing tool_call_id')
    } else if (message.tool_call_id !== null || message.tool_outcome !== null) {
      throw new Error('non-tool message has tool result fields')
    }
    const calls = storedCalls(message.tool_calls) ?? []
    if (message.role !== 'assistant' && message.tool_calls !== null) {
      throw new Error('non-assistant message has tool_calls')
    }
    const reviews = parseAutoReview(message.auto_review)
    if (message.role !== 'assistant' && message.auto_review !== null) {
      throw new Error('non-assistant message has auto_review')
    }
    parseToolDiffs(message.tool_diffs)
    if (message.role !== 'assistant' && message.tool_diffs !== null) {
      throw new Error('non-assistant message has tool_diffs')
    }
    const callIds = new Set(calls.map((call) => call.id))
    for (const callId of Object.keys(reviews)) {
      if (!callIds.has(callId)) delete reviews[callId]
    }
    validateContextItems(message)
    requireToolMedia(message.tool_media, 'message.tool_media')
    if (message.role !== 'tool' && message.tool_media.length > 0) {
      throw new Error('only tool messages may carry tool_media')
    }
  }
  for (const turn of turns) {
    if (!TURN_STATUSES.has(turn.status)) throw new Error(`unknown turn status: ${turn.status}`)
    if (turn.phase !== null && !TURN_PHASES.has(turn.phase)) throw new Error(`unknown turn phase: ${turn.phase}`)
    if (!(TURN_TRIGGERS as readonly string[]).includes(turn.trigger)) {
      throw new Error(`unknown turn trigger: ${turn.trigger}`)
    }
  }
  for (const run of runs) {
    if (run.status !== null && !TURN_STATUSES.has(run.status))
      throw new Error(`unknown sub-agent status: ${run.status}`)
    if (!SUB_AGENT_KINDS.has(run.agent_kind)) {
      throw new Error(`unknown sub-agent kind: ${run.agent_kind}`)
    }
  }
}

/** The snapshot's incident list, checked to the same shape the live event
 *  is — one validator for both, so a snapshot cannot admit what an event
 *  would refuse. */
function checkedAcpNotices(notices: unknown): AcpSessionNoticeInfoResponse[] {
  if (!Array.isArray(notices)) throw new Error('snapshot.acp_notices must be an array')
  notices.forEach((notice, index) => requireAcpSessionNotice(notice, `snapshot.acp_notices[${index}]`))
  return notices as AcpSessionNoticeInfoResponse[]
}

/** A tool call that already has its answer.
 *
 *  Both live paths need the same notion of "still outstanding": results and
 *  approvals arrive in the order the calls were made, so the first card without
 *  an answer is the one either of them is talking about. Two spellings of that
 *  would eventually disagree about a row whose gateway restarts its call ids
 *  at "0", which is the case they both exist to get right. */
const ANSWERED = new Set<ToolCallDisplay['status']>(['completed', 'denied', 'error'])

/**
 * What a call with no tool row and nothing waiting on it actually is.
 *
 * Not necessarily abandoned. The registry entry is removed the moment the user
 * decides, and the tool then runs and writes its row some time later — so there
 * is a window, as long as the tool takes, in which a perfectly live call has
 * neither an approval nor a result. Calling that `orphaned` puts a dead-looking
 * card on a tool that is at that moment editing a file.
 *
 * The turn is what tells them apart, and only a turn that positively says it
 * ended earns `orphaned`. A missing record is still inconclusive; an unknown
 * status is a broken first-party contract and is rejected.
 *
 * A row with no `turn_id` predates the record entirely and keeps the reading it
 * has always had.
 */
function unansweredStatus(turnId: string | null | undefined, turns: Map<string, TurnInfoResponse>) {
  if (!turnId) return 'orphaned' as const
  const status = turns.get(turnId)?.status
  if (status !== undefined && !TURN_STATUSES.has(status)) throw new Error(`unknown turn status: ${status}`)
  return status !== undefined && ENDED.has(status) ? ('orphaned' as const) : ('running' as const)
}

/**
 * Rebuild the display blocks of every assistant row from its stored columns.
 *
 * `pending` is what the backend is still holding a turn open for. Without it a
 * call with no tool row is indistinguishable from one that is waiting on the
 * user, and guessing `completed` — which is what this used to do — erases the
 * approval buttons and strands the turn forever.
 *
 * `turns` covers the other half of the same question: `pending` being read
 * after the transcript means a newly registered approval is never missed, but
 * nothing can close the window on the other side, where the approval is already
 * gone and the tool row has not landed yet.
 */
/** The strict `auto_review` column, keyed by call id. */
function parseAutoReview(raw: unknown): Record<string, AutoReviewVerdictInfoResponse> {
  if (raw == null) return {}
  const parsed = requireRecord(raw, 'message.auto_review')
  return Object.fromEntries(
    Object.entries(parsed).map(([callId, value]) => [
      callId,
      autoReviewVerdict(value, `message.auto_review.${callId}`),
    ]),
  )
}

/** The row's agent-reported diffs, keyed by call id, checked to the same
 *  shape the live event is. `{}` for a row with none. */
function parseToolDiffs(raw: unknown): Record<string, ToolCallDiffInfoResponse[]> {
  if (raw == null) return {}
  const parsed = requireRecord(raw, 'message.tool_diffs')
  for (const [callId, hunks] of Object.entries(parsed)) {
    requireToolCallDiffs(hunks, `message.tool_diffs.${callId}`)
  }
  return parsed as Record<string, ToolCallDiffInfoResponse[]>
}

export function hydrateBlocks(
  msgs: MessageInfoResponse[],
  pending: PendingApprovalInfoResponse[] = [],
  turns: TurnInfoResponse[] = [],
  runs: SubAgentRunInfoResponse[] = [],
  planReviews: PlanReviewSummaryInfoResponse[] = [],
): MessageViewModel[] {
  validateSnapshotContracts(msgs, turns, runs)
  const answers = toolRowsByAssistant(msgs)
  // Consumed as they match, so two calls sharing an id cannot both claim the
  // same approval.
  const waiting = indexApprovals(pending, false)
  const bubbled = indexApprovals(pending, true)
  const delegated = indexRuns(runs)
  const reviewedPlans = indexPlanReviews(planReviews)
  const byTurn = new Map(turns.map((t) => [t.id, t]))

  return msgs.map((m) => {
    if (m.role !== 'assistant') return m

    const blocks: ContentBlock[] = []
    if (m.reasoning_content) {
      blocks.push({ type: 'thinking', text: m.reasoning_content })
    }
    if (m.content) {
      blocks.push({ type: 'text', text: m.content })
    }
    if (m.tool_calls) {
      const tcs = storedCalls(m.tool_calls) ?? []
      // Consumed as they match, for the same reason as the approvals.
      const owned = [...(answers.get(m.id) ?? [])]
      const reviewed = parseAutoReview(m.auto_review)
      const diffed = parseToolDiffs(m.tool_diffs)
      for (const tc of tcs) {
        const answered = owned.findIndex((tm) => tm.tool_call_id === tc.id)
        const toolMsg = answered >= 0 ? owned.splice(answered, 1)[0] : undefined
        const stillWaiting = toolMsg ? undefined : waiting.get(m.id)?.get(tc.id)?.shift()
        // A question raised inside a delegated run, waiting on whoever is
        // reading this. Independent of the card's own status: `run_agent`
        // is still running, and that is what the card says.
        const nested = toolMsg ? undefined : bubbled.get(m.id)?.get(tc.id)?.shift()
        const run = delegated.get(m.id)?.get(tc.id)
        const planReview = reviewedPlans.get(m.id)?.get(tc.id)
        blocks.push({
          type: 'tool_call',
          data: {
            call_id: tc.id,
            tool_name: tc.function.name,
            arguments: tc.function.arguments,
            // Answered, waiting, still going, or abandoned — none of which
            // the transcript alone can tell apart.
            status: toolMsg
              ? outcomeOf(toolMsg)
              : planReview
                ? planReviewToolStatus(planReview.status)
                : stillWaiting
                  ? stillWaiting.bubbled
                    ? 'awaiting_parent'
                    : 'pending'
                  : unansweredStatus(m.turn_id, byTurn),
            result: toolMsg?.content,
            // Left off when the answer has to come from elsewhere, so that
            // "has an id" and "can be answered here" stay the same thing.
            approval_id: stillWaiting?.bubbled ? undefined : stillWaiting?.approval_id,
            plan_review_id: planReview?.review_id,
            retry: escalationOf(stillWaiting?.retry),
            acp_escalation: stillWaiting?.acp_escalation ?? undefined,
            sub_agent: run?.spawned_turn_id
              ? {
                  conversation_id: run.conversation_id,
                  turn_id: run.spawned_turn_id,
                  kind: run.agent_kind,
                  steps: run.steps,
                  status: run.status,
                }
              : undefined,
            nested_approval: nested
              ? {
                  approval_id: nested.approval_id,
                  call_id: nested.provider_call_id,
                  tool_name: nested.tool_name,
                  arguments: nested.arguments,
                  retry: escalationOf(nested.retry),
                  sub_conversation_id: nested.sub_conversation_id ?? undefined,
                }
              : undefined,
            auto_review: reviewed[tc.id],
            diffs: diffed[tc.id],
            media: toolMsg?.tool_media.length ? toolMsg.tool_media : undefined,
          },
        })
        if (toolMsg && outcomeOf(toolMsg) === 'completed' && tc.function.name === LEGACY_STICKER_TOOL) {
          const sticker = stickerBlockFrom(tc.function.arguments, toolMsg.content)
          if (sticker) blocks.push(sticker)
        }
      }
    }
    // A question still waiting on this row for a call the row does not hold.
    // A hosted round writes its calls only when it closes, so after a reload
    // the round being worked on is stored without them — and a question with
    // no card is one the reader cannot answer from the transcript at all,
    // while the agent waits until the turn is stopped. Drawn from what the
    // question itself carries.
    for (const bucket of waiting.get(m.id)?.values() ?? []) {
      for (const p of bucket.splice(0)) blocks.push(approvalCard(p))
    }
    return { ...m, _blocks: blocks.length > 0 ? blocks : undefined }
  })
}

/** A card drawn from a question alone, for a call no stored row holds. */
function approvalCard(p: {
  provider_call_id: string
  tool_name: string
  arguments: string
  approval_id: string
  retry: ApprovalRetry | null
  acp_escalation?: AcpApprovalEscalation | null
}): Extract<ContentBlock, { type: 'tool_call' }> {
  return {
    type: 'tool_call',
    data: {
      call_id: p.provider_call_id,
      tool_name: p.tool_name,
      arguments: p.arguments,
      status: 'pending',
      approval_id: p.approval_id,
      retry: escalationOf(p.retry),
      acp_escalation: p.acp_escalation ?? undefined,
    },
  }
}

/** Archived history may contain calls from the retired custom sticker tool. */
const LEGACY_STICKER_TOOL = 'send_sticker'

function stickerBlockFrom(
  argumentsJson: string,
  resultJson?: string,
): Extract<ContentBlock, { type: 'sticker' }> | null {
  for (const raw of [resultJson, argumentsJson]) {
    if (!raw) continue
    try {
      const value = JSON.parse(raw) as { sticker_id?: unknown; name?: unknown }
      if (typeof value.sticker_id === 'string' && value.sticker_id) {
        return {
          type: 'sticker',
          sticker_id: value.sticker_id,
          name: typeof value.name === 'string' ? value.name : undefined,
        }
      }
    } catch {
      /* tool output may be plain text */
    }
  }
  return null
}

/**
 * Reuse the previous object for every row the snapshot did not actually change.
 *
 * A snapshot from the backend deserialises into all-new objects, so assigning it
 * wholesale invalidates `React.memo` for the entire list even when only the last
 * row moved. Reusing the old reference also keeps its `_blocks`, which were built
 * incrementally from the stream.
 *
 * Rows whose stored columns did change still get the snapshot's object, and with
 * it a rebuilt `_blocks` — the streaming assistant row is the usual case, since
 * `handleReasoning` writes only to `_blocks` while the DB row carries
 * `reasoning_content`. That one row reorders on reload; the history above it does
 * not, which is what matters for list identity.
 */
export function reconcileMessages(prev: MessageViewModel[], next: MessageViewModel[]): MessageViewModel[] {
  if (prev.length === 0) return next
  const byId = new Map(prev.map((m) => [m.id, m]))
  let identical = prev.length === next.length
  const out = next.map((m, i) => {
    const old = byId.get(m.id)
    if (old && sameStoredFields(old, m) && samePlanReviewProjection(old, m) && sameApprovalProjection(old, m)) {
      if (prev[i] !== old) identical = false
      return old
    }
    identical = false
    return old ? keepAnswered(old, m) : m
  })
  return identical ? prev : out
}

function planReviewProjection(message: MessageViewModel): string[] {
  return (message._blocks ?? []).flatMap((block) =>
    block.type === 'tool_call' && block.data.plan_review_id
      ? [`${block.data.call_id}\0${block.data.plan_review_id}\0${block.data.status}`]
      : [],
  )
}

function samePlanReviewProjection(a: MessageViewModel, b: MessageViewModel): boolean {
  const left = planReviewProjection(a)
  const right = planReviewProjection(b)
  return left.length === right.length && left.every((value, index) => value === right[index])
}

/** Live approval overlays come from `snap.pending_approvals` rather than
 *  persisted message columns. Without comparing them, `reconcileMessages`
 *  would reuse a stale `pending` card even after the snapshot reports that
 *  approval is no longer waiting on the backend. */
function approvalProjection(message: MessageViewModel): string[] {
  return (message._blocks ?? []).flatMap((block) =>
    block.type === 'tool_call' && (block.data.approval_id || block.data.nested_approval)
      ? [
          `${block.data.call_id}\0${block.data.status}\0${block.data.approval_id ?? ''}\0${block.data.nested_approval?.approval_id ?? ''}`,
        ]
      : [],
  )
}

function sameApprovalProjection(a: MessageViewModel, b: MessageViewModel): boolean {
  const left = approvalProjection(a)
  const right = approvalProjection(b)
  return left.length === right.length && left.every((value, index) => value === right[index])
}

/**
 * A row the snapshot supersedes keeps whatever it already knew the answer to.
 *
 * The snapshot's cards are rebuilt from the database, and the database is
 * behind: a result is announced to the window before its row is written, and
 * the whole round's calls are written before any of them runs. So a read taken
 * mid-round describes calls as still going that this window has already been
 * told finished — and told once, because the event does not come again. Taking
 * the snapshot's word for it reverts a finished card to "running" for good:
 * once the turn ends the row's stored columns stop changing, so every later
 * reload reuses this same object.
 *
 * Only ever forwards. A card that has an outcome here keeps it; nothing else is
 * carried over, because for everything else the database is the one that knows.
 * Results do not un-happen, which is what makes the direction safe to assume
 * without either side carrying a timestamp.
 *
 * Matched by consuming, not by lookup: two cards under one row can share an id
 * once a snapshot and a live event have both put one there, and the second must
 * not claim the first's answer.
 */
function keepAnswered(local: MessageViewModel, fresh: MessageViewModel): MessageViewModel {
  const answered = (local._blocks ?? []).filter(
    (b): b is Extract<ContentBlock, { type: 'tool_call' }> => b.type === 'tool_call' && ANSWERED.has(b.data.status),
  )
  if (answered.length === 0 || !fresh._blocks) return fresh
  const taken = new Set<number>()
  let carried = false
  const blocks = fresh._blocks.map((b) => {
    if (b.type !== 'tool_call' || ANSWERED.has(b.data.status)) return b
    const at = answered.findIndex((c, i) => !taken.has(i) && c.data.call_id === b.data.call_id)
    if (at < 0) return b
    taken.add(at)
    carried = true
    const was = answered[at].data
    return {
      ...b,
      data: { ...b.data, status: was.status, result: was.result, media: was.media, approval_id: undefined },
    }
  })
  return carried ? { ...fresh, _blocks: blocks } : fresh
}

function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) {
      if (!jsonEqual(a[i], b[i])) return false
    }
    return true
  }
  if (Array.isArray(b)) return false
  const ao = a as Record<string, unknown>
  const bo = b as Record<string, unknown>
  const aKeys = Object.keys(ao)
  const bKeys = Object.keys(bo)
  if (aKeys.length !== bKeys.length) return false
  for (let i = 0; i < aKeys.length; i++) {
    const k = aKeys[i]
    if (!Object.prototype.hasOwnProperty.call(bo, k) || !jsonEqual(ao[k], bo[k])) return false
  }
  return true
}

/** Compares every persisted column, ignoring the front-end-only `_blocks`. Keys
 *  are read off the snapshot so columns the TS type does not declare yet still
 *  count. */
function sameStoredFields(a: MessageViewModel, b: MessageViewModel): boolean {
  for (const key of Object.keys(b) as (keyof MessageViewModel)[]) {
    if (key === '_blocks') continue
    if (
      key === 'tool_calls' ||
      key === 'auto_review' ||
      key === 'tool_diffs' ||
      key === 'context_items' ||
      key === 'tool_media'
    ) {
      if (!jsonEqual(a[key], b[key])) return false
      continue
    }
    if (a[key] !== b[key]) return false
  }
  return true
}

/** Where a waiting card lives and what it is asking about. Everything needed to
 *  redraw it, keyed elsewhere by the `approval_id` that answers it. */
/**
 * One question waiting on a person, held where a conversation's session cannot
 * hide it.
 *
 * `pendingApprovals` on a session answers "which id is this card waiting for",
 * and is only ever written for a conversation somebody has opened —
 * `ensureSession` runs when `ChatView` mounts, and `handleToolApproval` returns
 * early without one. That is the right shape for a card and the wrong shape for
 * a queue: the whole reason a queue exists is the conversations nobody is
 * looking at, and those are exactly the ones with no session.
 *
 * So this is the answer to "what is waiting on you", indexed by `approval_id`
 * and carrying enough to draw the question outside any transcript. It is
 * populated for every conversation, open or not.
 */
interface ToolAttentionItem {
  conversationId: string
  approvalId: string
  providerCallId: string
  messageId: string
  toolName: string
  /** What the call was made with, as JSON. Kept here rather than read off the
   *  transcript for the same reason the backend sends it: the row may be in a
   *  conversation this client has never loaded. */
  arguments: string
  retry?: ApprovalEscalation
  /** `ask` is a question with a form behind it, which no queue row can answer —
   *  it offers a way in instead. Split here rather than by comparing the tool
   *  name at each call site. */
  kind: 'approval' | 'ask'
  /** Set when a delegated run is asking. The question is filed under the
   *  parent, but the call's result and stop land on this conversation. */
  subConversationId?: string
  /** When the backend registered the question — the value on its announcing
   *  event and on `allPendingApprovals` alike, so a question rebuilt after a
   *  reload keeps its time. */
  askedAt: number
}

export type PlanReviewAttentionStage = 'review'

interface PlanReviewAttentionItem {
  conversationId: string
  /** Kept as the common queue key; for this variant it is the review id, not
   *  an ApprovalWaiter address. */
  approvalId: string
  reviewId: string
  documentId: string
  revisionId: string
  turnId: string
  stage: PlanReviewAttentionStage
  kind: 'plan_review'
  askedAt: AttentionAskedAt
}

/**
 * When a question was asked, in epoch milliseconds. A tool approval always has
 * one: the backend stamps it when the question is registered. `null` only for a
 * plan review rebuilt from a snapshot, which does not say — and stamping the
 * moment of the reload would call an hour-old question "just now".
 */
export type AttentionAskedAt = number | null

export type AttentionItem = ToolAttentionItem | PlanReviewAttentionItem

export { isAskTool }

export interface PendingApprovalEntry {
  providerCallId: string
  /** The assistant row the card sits under. Needed because a provider call id
   *  does not identify one on its own once it repeats. */
  messageId: string
  /** The call this one retries, for sandbox escalations. */
  originCallId?: string
  toolName: string
  retry?: ApprovalEscalation
}

export interface ConversationSession {
  messages: MessageViewModel[]
  streaming: boolean
  /** Which run of a turn is streaming here, so a stop event can be told from
   *  someone else's. Null when nothing is running, and also for a turn that
   *  died before it wrote its first message — those send a stop with no id and
   *  are accepted on that basis. */
  activeTurnId: string | null
  /** A literal `!` command is not a model turn, but it still owns the composer
   *  and Stop button while the backend process is alive. Kept on the session
   *  so switching conversations cannot forget it. */
  activeShellTurnId: string | null
  /** A durable result revision per shell message. Cards subscribe to this
   *  narrow signal and rehydrate raw output only after the matching finish. */
  shellResultKeys: Record<string, string>
  /** A turn belonging to somebody else — a QQ session answering the same
   *  conversation — that announced itself while this window still had an
   *  optimistic turn of its own outstanding.
   *
   *  Held rather than acted on, because at that moment it is genuinely unknown
   *  which of the two owns the conversation: the local id was minted before the
   *  request was sent, and the backend has not answered yet. If the local
   *  request comes back refused, this is what was running all along and it
   *  takes over; if the local turn writes its own first message, the local one
   *  won and this is discarded. */
  candidateTurnId: string | null
  /** The request is being sent again after a failure, and this is which go.
   *
   *  Set before the backoff rather than after it, because the wait is the part
   *  anyone is actually sitting through: a turn that says nothing for it is
   *  indistinguishable from one that has hung, which is what a fixed "working…"
   *  made it look like.
   *
   *  Cleared by the first sign the new attempt is alive — text, reasoning or a
   *  tool call — and at every turn boundary. Not by the `reset` that follows it:
   *  that one only marks the end of the wait, and the request it precedes can
   *  itself take a while. */
  retry: { attempt: number; max: number; delayMs: number } | null
  compacting: boolean
  /** Something the reader did, or a turn they started, failed — and this is
   *  the backend's reason. Stays until the next turn starts, the reader
   *  dismisses it, or the action is retried; a reload of the transcript does
   *  not clear it, because a reload is exactly what follows a failure, and
   *  clearing it there is how an error was shown for one frame and lost. */
  error: string | null
  /** A copy from a message's menu that the clipboard refused. Not `error`:
   *  that slot holds a failed send or stop until the next turn, and a copy
   *  written over it took the more important reason off the screen. The next
   *  copy that succeeds clears it. */
  clipboardError: string | null
  /** The transcript could not be read. Separate from `error` because it has
   *  the opposite lifetime: the next successful read is the state genuinely
   *  changing, so that — and only that — clears it. */
  loadError: string | null
  /** The checklist could not be read. Its own slot so that a messages read
   *  succeeding cannot clear it, nor it a messages failure. */
  todosError: string | null
  fulfilledUnseen: boolean
  /** Keyed by `approval_id`. A record rather than the single slot this used to
   *  be: nothing stops a turn from having two questions outstanding, and the
   *  old slot silently dropped the first one. */
  pendingApprovals: Record<string, PendingApprovalEntry>
  pendingAsks: Record<string, PendingApprovalEntry>
  generation: number
  /** The checklist the model is working through, or null when there is none. */
  activeTodos: TodoArgs | null
  /** Keyboard panels the user opened or closed by hand, keyed by the panel's
   *  own key (a call id, or a bubble's reasoning). Absent means "follow the
   *  automatic policy"; once a panel appears here it keeps whatever the user
   *  chose. Lives on the session so the choice survives the post-turn reload
   *  and switching conversations and back. */
  redactionNotice: { redactedCount: number; rules: string[] } | null
  /** What a hosted Claude Code session reported about itself, one entry per
   *  incident at its latest revision. Filled from the snapshot and kept up to
   *  date by `acp_notice` events; a native conversation's stays empty. */
  acpNotices: AcpSessionNoticeInfoResponse[]
  expandedPanels: Record<string, boolean>
  /** Steps on the path with more than one version, keyed by the version
   *  currently shown. Empty until something has been regenerated. */
  branches: Record<string, BranchPointInfoResponse>
  /** True while a switch is in flight, so the pager cannot be clicked again
   *  before the new path lands. */
  switchingBranch: boolean
  /** How each run of the agent loop ended, as the backend judged it.
   *
   *  Not derivable here. A turn that stopped without recording an ending leaves
   *  rows that look exactly like a turn that ended on a tool call, and only the
   *  backend's live register of what is running can say which. Empty until the
   *  first snapshot lands, which reads as "no opinion" everywhere. */
  turns: TurnInfoResponse[]
  /** What set each turn going, as its `message_start` said, for turns the
   *  last snapshot does not know yet. A turn nobody asked for has to be told
   *  apart from the one before it while it is still streaming, not only once
   *  it has been reloaded. */
  liveTriggers: Record<string, TurnTrigger>
  /** Monotonic recency counter used for LRU eviction of idle session payloads. */
  lastAccessedAt: number
  /** True when the session was auto-created solely by a background stream event
   *  (e.g. a delegated sub-agent) and never explicitly opened by a view. */
  ephemeral: boolean
}

export interface StreamChunk {
  convId: string
  messageId: string
  type: 'text' | 'reasoning'
  content: string
}

const MAX_HYDRATED_SESSIONS = 5
let sessionAccessSeq = 0
function nextAccessSeq(): number {
  return ++sessionAccessSeq
}

function defaultSession(): ConversationSession {
  return {
    messages: [],
    streaming: false,
    activeTurnId: null,
    activeShellTurnId: null,
    shellResultKeys: {},
    candidateTurnId: null,
    retry: null,
    compacting: false,
    error: null,
    clipboardError: null,
    loadError: null,
    todosError: null,
    fulfilledUnseen: false,
    pendingApprovals: {},
    pendingAsks: {},
    generation: 0,
    activeTodos: null,
    redactionNotice: null,
    acpNotices: [],
    expandedPanels: {},
    branches: {},
    switchingBranch: false,
    turns: [],
    liveTriggers: {},
    lastAccessedAt: nextAccessSeq(),
    ephemeral: false,
  }
}

function clearSessionPayload(session: ConversationSession): void {
  session.messages = []
  session.turns = []
  session.branches = {}
  session.acpNotices = []
  session.pendingApprovals = {}
  session.pendingAsks = {}
  session.expandedPanels = {}
  session.activeTodos = null
  session.liveTriggers = {}
  session.shellResultKeys = {}
}

function evictIdleSessionsDraft(state: ConversationStore): void {
  const hydrated: Array<{ id: string; lastAccessedAt: number; evictable: boolean }> = []
  for (const [id, session] of Object.entries(state.sessions)) {
    if (session.messages.length === 0 && session.turns.length === 0) continue
    const protectedSession =
      id === state.activeId ||
      session.streaming ||
      session.activeShellTurnId !== null ||
      (state.watchedSessions[id] ?? 0) > 0
    hydrated.push({ id, lastAccessedAt: session.lastAccessedAt, evictable: !protectedSession })
  }
  if (hydrated.length <= MAX_HYDRATED_SESSIONS) return
  let excess = hydrated.length - MAX_HYDRATED_SESSIONS
  const evictable = hydrated.filter((entry) => entry.evictable).sort((a, b) => a.lastAccessedAt - b.lastAccessedAt)
  for (const entry of evictable) {
    if (excess <= 0) break
    const session = state.sessions[entry.id]
    if (session) clearSessionPayload(session)
    excess -= 1
  }
}

/**
 * Applies a batch of streaming text/reasoning chunks in a single shallow copy,
 * avoiding Immer proxy creation and recursive `autoFreeze` on the 24 ms hot path.
 */
function applyStreamChunks(state: ConversationStore, chunks: readonly StreamChunk[]): ConversationStore {
  if (chunks.length === 0) return state
  let nextSessions: Record<string, ConversationSession> | null = null
  const clonedSessions = new Set<string>()
  const clonedMessages = new Map<string, Set<number>>()

  for (const chunk of chunks) {
    const sessions = nextSessions ?? state.sessions
    const existing = sessions[chunk.convId]
    if (!existing) continue
    const idx = findAssistantMsg(existing.messages, chunk.messageId)
    if (idx < 0) continue

    if (!nextSessions) nextSessions = { ...state.sessions }
    let session = nextSessions[chunk.convId]
    if (!clonedSessions.has(chunk.convId)) {
      session = { ...session, messages: session.messages.slice(), retry: null }
      nextSessions[chunk.convId] = session
      clonedSessions.add(chunk.convId)
    } else if (session.retry !== null) {
      session.retry = null
    }

    let msgSet = clonedMessages.get(chunk.convId)
    if (!msgSet) {
      msgSet = new Set<number>()
      clonedMessages.set(chunk.convId, msgSet)
    }

    let target = session.messages[idx]
    if (!msgSet.has(idx)) {
      target = { ...target, _blocks: target._blocks ? target._blocks.slice() : [] }
      session.messages[idx] = target
      msgSet.add(idx)
    }

    const blocks = target._blocks!
    const lastIdx = blocks.length - 1
    const last = lastIdx >= 0 ? blocks[lastIdx] : undefined
    if (chunk.type === 'text') {
      if (last?.type === 'text') {
        blocks[lastIdx] = { type: 'text', text: last.text + chunk.content }
      } else {
        blocks.push({ type: 'text', text: chunk.content })
      }
      target.content += chunk.content
    } else {
      if (last?.type === 'thinking') {
        blocks[lastIdx] = { type: 'thinking', text: last.text + chunk.content }
      } else {
        blocks.push({ type: 'thinking', text: chunk.content })
      }
    }
  }

  return nextSessions ? { ...state, sessions: nextSessions } : state
}

/**
 * Take a question out of the queue, wherever it was answered.
 *
 * Called from every path that retires an approval, including the ones that run
 * for a conversation with no session — those are the paths that used to leave
 * nothing behind, because the only record was on the session. A no-op for an id
 * that was never queued, which is the common case: the queue skips the
 * conversation the reader is already looking at.
 */
function retireAttention(state: ConversationStore, approvalId: string) {
  if (!state.attention[approvalId]) return
  delete state.attention[approvalId]
  state.attentionOrder = state.attentionOrder.filter((id) => id !== approvalId)
  delete state.stackIgnored[approvalId]
}

function planReviewAttentionStage(
  review: Pick<PlanReviewSummaryInfoResponse, 'status'>,
): PlanReviewAttentionStage | null {
  if (review.status === 'pending') return 'review'
  return null
}

function applyPlanReviewAttention(
  state: ConversationStore,
  conversationId: string,
  reviews: PlanReviewSummaryInfoResponse[],
) {
  const current = Object.values(state.attention).filter(
    (item): item is PlanReviewAttentionItem => item.kind === 'plan_review' && item.conversationId === conversationId,
  )
  const required = new Set(
    reviews.filter((review) => planReviewAttentionStage(review) !== null).map((review) => review.review_id),
  )
  for (const item of current) {
    if (!required.has(item.reviewId)) retireAttention(state, item.approvalId)
  }
  for (const review of reviews) {
    const stage = planReviewAttentionStage(review)
    if (stage === null) continue
    const askedAt = state.attention[review.review_id]?.askedAt ?? null
    state.attention[review.review_id] = {
      approvalId: review.review_id,
      reviewId: review.review_id,
      conversationId: review.conversation_id,
      documentId: review.document_id,
      revisionId: review.revision_id,
      turnId: review.turn_id,
      stage,
      kind: 'plan_review',
      askedAt,
    }
    if (!state.attentionOrder.includes(review.review_id)) state.attentionOrder.push(review.review_id)
  }
}

/** What a card needs of an escalation: the kind and the reason. The origin
 *  call id travels separately, on the pending entry. */
function escalationOf(retry: ApprovalRetry | null | undefined): ApprovalEscalation | undefined {
  return retry ? { kind: retry.kind, reason: retry.reason } : undefined
}

function applyPendingApprovals(session: ConversationSession, pending: PendingApprovalInfoResponse[]) {
  session.pendingApprovals = {}
  session.pendingAsks = {}
  for (const row of pending) {
    if (row.bubbled) continue
    const entry: PendingApprovalEntry = {
      providerCallId: row.provider_call_id,
      messageId: row.assistant_message_id,
      originCallId: row.retry?.origin_call_id,
      toolName: row.tool_name,
      retry: escalationOf(row.retry),
    }
    if (isAskTool(row.tool_name)) session.pendingAsks[row.approval_id] = entry
    else session.pendingApprovals[row.approval_id] = entry
  }
}

function dropNested(state: ConversationStore, approvalId: string) {
  for (const session of Object.values(state.sessions)) {
    for (const m of session.messages) {
      for (const b of m._blocks ?? []) {
        if (b.type === 'tool_call' && b.data.nested_approval?.approval_id === approvalId) {
          b.data.nested_approval = undefined
        }
      }
    }
  }
}

function indexBranches(points: BranchPointInfoResponse[]): Record<string, BranchPointInfoResponse> {
  const entries = points.map((value, pointIndex) => {
    const point = requireExactKeys(
      value,
      ['message_id', 'index', 'total', 'sibling_ids'],
      `message tree.branches[${pointIndex}]`,
    )
    if (typeof point.message_id !== 'string' || !point.message_id) {
      throw new Error(`message tree.branches[${pointIndex}].message_id is invalid`)
    }
    if (!Number.isInteger(point.index) || !Number.isInteger(point.total) || (point.total as number) < 2) {
      throw new Error(`message tree.branches[${pointIndex}] has invalid pagination`)
    }
    const index = point.index as number
    const total = point.total as number
    if (!Array.isArray(point.sibling_ids) || point.sibling_ids.some((id) => typeof id !== 'string' || !id)) {
      throw new Error(`message tree.branches[${pointIndex}].sibling_ids is invalid`)
    }
    if (
      point.sibling_ids.length !== total ||
      index < 0 ||
      index >= total ||
      point.sibling_ids[index] !== point.message_id ||
      new Set(point.sibling_ids).size !== point.sibling_ids.length
    ) {
      throw new Error(`message tree.branches[${pointIndex}] is inconsistent`)
    }
    return [point.message_id, point as unknown as BranchPointInfoResponse] as const
  })
  if (new Set(entries.map(([messageId]) => messageId)).size !== entries.length) {
    throw new Error('message tree.branches contains duplicate message ids')
  }
  return Object.fromEntries(entries)
}

/**
 * Follow a turn this session never saw start.
 *
 * `streaming` is set when this window sends and cleared when the stop for that
 * turn arrives, which covers the whole life of a turn — but only for the window
 * that sent it. A session built after the fact knows nothing: a reload during a
 * long answer, or opening a conversation another window (or a QQ session) is
 * already answering. The composer would be unlocked, the turn would render as a
 * finished empty answer, and the send it invites is one the backend refuses with
 * "this conversation is already answering".
 *
 * `running` in a snapshot is exactly the signal needed, and is stronger than the
 * stored column: the backend replaces it with `interrupted` for any turn its
 * coordinator is not currently holding, so a row left behind by a killed process
 * never reads this way. A `running` turn is one somebody is running now.
 *
 * Adopts, never releases: a snapshot fetched between `beginTurn` and the backend
 * writing the turn record shows nothing running, and unlocking on that would
 * undo the lock the send just took. Ending a turn stays the stop event's job.
 *
 * And it keeps out of the way of a session that is already following one. A
 * window with its own turn outstanding may well see somebody else's named here —
 * that is the same ambiguity `handleMessageStart` refuses to resolve, because at
 * that moment the local id was minted before the request went out and nobody
 * knows which of the two holds the conversation. Overwriting from a snapshot
 * would resolve it by guessing, and hand the wrong turn's stop the power to
 * unlock the composer.
 */
function adoptLiveTurn(session: ConversationSession, turns: TurnInfoResponse[]): void {
  if (session.streaming) return
  // The most recent, on the off chance there is more than one. The coordinator
  // allows a conversation only one live turn, so this is belt and braces.
  const running = turns.filter((t) => t.status === 'running')
  const live = running[running.length - 1]
  if (!live) return
  session.streaming = true
  session.activeTurnId = live.id
}

// A DB snapshot can be stale while a stream is in flight: the streaming assistant
// row still has empty content in the DB, and a just-sent user bubble may not be
// persisted yet. Keep the local versions of those instead of overwriting them,
// but reconcile their pending approvals against the backend's live register so a
// question already answered (or settled in another window) never resurfaces as a
// dead approval card on reload.
function reconcileStreamingApprovals(
  message: MessageViewModel,
  liveApprovalIds: ReadonlySet<string>,
): MessageViewModel {
  const blocks = message._blocks
  if (!blocks?.length) return message
  let changed = false
  const nextBlocks = blocks.map((block) => {
    if (block.type !== 'tool_call') return block
    const staleOwn = block.data.approval_id !== undefined && !liveApprovalIds.has(block.data.approval_id)
    const staleNested =
      block.data.nested_approval !== undefined && !liveApprovalIds.has(block.data.nested_approval.approval_id)
    if (!staleOwn && !staleNested) return block
    changed = true
    return {
      ...block,
      data: {
        ...block.data,
        ...(staleOwn
          ? {
              status: block.data.status === 'pending' ? ('approved' as const) : block.data.status,
              approval_id: undefined,
              retry: undefined,
            }
          : {}),
        ...(staleNested ? { nested_approval: undefined } : {}),
      },
    }
  })
  return changed ? { ...message, _blocks: nextBlocks } : message
}

function mergeSnapshot(
  session: ConversationSession,
  snapshot: MessageViewModel[],
  pendingApprovals: PendingApprovalInfoResponse[],
): MessageViewModel[] {
  if (!session.streaming) return snapshot
  const liveApprovalIds = new Set(pendingApprovals.map((p) => p.approval_id))
  const local = session.messages
  const snapshotIds = new Set(snapshot.map((m) => m.id))
  const merged = snapshot.map((m) => {
    if (m.role === 'assistant' && !m.content && !m.tool_calls) {
      const lm = local.find((x) => x.id === m.id)
      if (lm?._blocks?.length) {
        const reconciled = reconcileStreamingApprovals(lm, liveApprovalIds)
        if (reconciled.model_id == null && m.model_id != null) {
          return {
            ...reconciled,
            model_id: m.model_id,
            provider_id: reconciled.provider_id ?? m.provider_id,
            provider_name: reconciled.provider_name ?? m.provider_name,
          }
        }
        return reconciled
      }
    }
    return m
  })
  const persistedUserContents = new Set(snapshot.filter((m) => m.role === 'user').map((m) => m.content))
  let lastAssistant: MessageViewModel | undefined
  for (let i = local.length - 1; i >= 0; i--) {
    if (local[i].role === 'assistant') {
      lastAssistant = local[i]
      break
    }
  }
  for (const lm of local) {
    if (snapshotIds.has(lm.id)) continue
    if (lm.id.startsWith('temp-user-')) {
      if (!persistedUserContents.has(lm.content)) merged.push(lm)
    } else if (lm === lastAssistant && lm._blocks?.length) {
      merged.push(reconcileStreamingApprovals(lm, liveApprovalIds))
    }
  }
  return merged
}

function findAssistantMsg(msgs: MessageViewModel[], messageId?: string): number {
  if (messageId) {
    const idx = msgs.findIndex((m) => m.id === messageId)
    if (idx >= 0) return idx
  }
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (msgs[i].role === 'assistant') return i
  }
  return -1
}

export interface ConversationStore {
  conversations: ConversationInfoResponse[]
  activeId: string | null
  projects: ProjectInfoResponse[]
  activeProjectId: string | null

  sessions: Record<string, ConversationSession>
  /** Reference counts for sessions actively observed outside `activeId`
   *  (e.g. an open `SubAgentSheet` or visible board columns), protecting them
   *  from LRU eviction and allowing post-turn snapshot refreshes. */
  watchedSessions: Record<string, number>

  /** How many iterations each delegated run has taken, keyed by the run's turn.
   *
   *  Not per session, and not counted off the sub-agent's message list: that
   *  list also holds whatever the user typed into the run afterwards, and the
   *  card is reporting on one delegation rather than on a conversation. Keyed
   *  by turn, only runs that have announced themselves are counted, so this
   *  cannot fill up with every turn in the app. */
  subAgentSteps: Record<string, number>

  /** How many background commands each conversation has running, for the
   *  ones that have any. Beside `attention` rather than on a session for the
   *  same reason: the sidebar marks conversations nobody has opened, and a
   *  session exists only for one that has been. Replaced whole from
   *  `backgroundTaskRunningCounts` whenever a task moves. */
  backgroundRunning: Record<string, number>
  setBackgroundRunning: (rows: { conversation_id: string; running: number }[]) => void

  /** Every question waiting on a person, keyed by `approval_id`. See
   *  `AttentionItem` for why this is not on the session. */
  attention: Record<string, AttentionItem>
  /** The order they are offered in. Separate from `attention` because the queue
   *  can be reordered without anything about the questions changing: deferring
   *  one moves it to the end and nothing else. */
  attentionOrder: string[]
  /** Questions the reader took off the floating notification stack. Only the
   *  stack reads this: the question is still owed, the inbox still lists it and
   *  the sidebar dot still lights. Cleared by `retireAttention`, so an answer on
   *  any path — card, toast, inbox, stop, orphan — takes the entry with it. */
  stackIgnored: Record<string, true>
  /** An approval the keyboard shortcut asked to refuse. Refusing needs a
   *  reason typed, so the shortcut cannot finish the job itself: it names the
   *  question here, and the panel that owns it switches to its reason field
   *  and clears this. Transient — nothing reads it after that. */
  denyRequestApprovalId: string | null

  /** Where the reader came from, innermost last. Empty whenever they are
   *  looking at something they picked from the sidebar.
   *
   *  An explicit stack rather than following `parent_conversation_id` back up:
   *  the two answer different questions. The parent link says who spawned this,
   *  which is not necessarily who was on screen a moment ago. */
  // TODO: this is a second navigation stack. `stores/nav-store.ts` owns the
  // real one — routes plus in-screen guards, with `lib/history-bridge.ts` as
  // the only writer of `window.history` and the only listener of `popstate`,
  // tied together by `depth === stack.length - 1 + guards.length`. Two stacks
  // means one back gesture with two truths: the system back key on mobile
  // unwinds nav-store's and leaves this one where it was.
  //
  // Fix is to drill in through nav-store — most likely a `NavEntry` variant
  // carrying the conversation id — and delete these three. Read the depth
  // invariant before adding a level to it: getting that wrong is a back key
  // that goes somewhere nobody asked for.
  //
  // Left standing for now because the only way to notice is the system back key
  // on a phone, and the whole navigation layer is about to be rewritten with
  // boardui.
  navigationStack: string[]

  setActiveId: (id: string | null) => void
  /** Drill into a conversation, remembering the way back. */
  openConversation: (id: string) => void
  goBack: () => void
  setActiveProjectId: (id: string | null) => void
  refreshConversations: () => Promise<ConversationInfoResponse[]>
  refreshProjects: () => Promise<void>
  resyncAfterReconnect: () => Promise<void>

  ensureSession: (convId: string) => void
  /** Register an active observer for `convId` (returns cleanup). */
  watchSession: (convId: string) => () => void
  /** Drop a deleted conversation's session from memory. */
  removeSession: (convId: string) => void
  /** Evict hydrated payloads from oldest idle sessions past the LRU cap. */
  evictInactiveSessions: () => void
  /** Reload the active path and live shell lease. False means a newer event
   *  superseded the response before it could be applied. */
  loadMessages: (convId: string) => Promise<boolean>
  switchBranch: (convId: string, messageId: string) => Promise<void>

  /** Lock the composer and name the turn in one step, before the request goes
   *  out. Naming it only when the first message arrives would leave a stretch —
   *  lease, assistant, provider config, possibly a whole compaction — where the
   *  session is streaming under no id at all, and any stop landing there, the
   *  previous turn's included, would be taken for this one's. */
  beginTurn: (convId: string, turnId: string) => void
  /** The request never got off the ground. Identity-checked like a stop: a
   *  rejection that lands after the user has already resent must not unlock the
   *  composer on the turn that replaced it — nor report its failure against it,
   *  which is why the message is written here rather than by a separate
   *  `setError` the caller makes first. */
  abortTurn: (convId: string, turnId: string, error?: string) => void
  beginShellCommand: (convId: string, turnId: string) => void
  abortShellCommand: (convId: string, turnId: string, error?: string) => void
  finishShellCommand: (result: UserCommandResultResponse) => void
  handleMessageStart: (
    convId: string,
    messageId: string,
    turnId?: string,
    trigger?: TurnTrigger,
    modelId?: string | null,
  ) => void
  handleUserMessage: (convId: string, messageId: string, content: string) => void
  handleStreamChunks: (chunks: readonly StreamChunk[]) => void
  handleText: (convId: string, messageId: string, content: string) => void
  handleReasoning: (convId: string, messageId: string, content: string) => void
  handleToolCall: (convId: string, messageId: string, callId: string, toolName: string, args: string) => void
  /** A card already drawn now knows what it is. Hosted ACP sessions announce a
   *  call as soon as one is coming, which can be before its arguments have
   *  finished streaming — so the first draw can say "Terminal" with nothing in
   *  it. Safe to match by id there, and only there: an ACP `toolCallId` is
   *  unique within its session, while a provider call id is not. */
  reviseToolCall: (convId: string, messageId: string, callId: string, toolName: string, args: string) => void
  handleToolApproval: (
    convId: string,
    messageId: string,
    approvalId: string,
    callId: string,
    toolName: string,
    /** What the call was made with. Recorded even for a conversation with no
     *  session, which is why it is not optional: the queue draws from it, and a
     *  row that can only say "run_command" is a yes/no about nothing. */
    args: string,
    /** When the backend registered the question. The event always says; this
     *  client never stamps a time of its own. */
    askedAt: number,
    retry?: ApprovalRetry,
    /** Set when a delegated run is asking. The card is the `run_agent` block
     *  named by this, and the question goes inside it — `callId` names a tool
     *  in the sub-agent's conversation, which this row never called. */
    bubble?: { parentCallId: string; subConversationId?: string },
    acpEscalation?: AcpApprovalEscalation,
  ) => void
  handlePlanReviewEvent: (event: PlanReviewEventInfo) => void
  /** A delegated run now exists. Arrives as soon as its conversation is
   *  written, not when it finishes, because the card has to be able to link to
   *  it and count its steps for the whole time it is running. */
  handleSubAgentStarted: (
    convId: string,
    messageId: string,
    callId: string,
    run: { conversationId: string; turnId: string; kind: SubAgentKind },
  ) => void
  /** The nested question has an answer, or can no longer get one. Cross-
   *  conversation events cannot do this: the sub-agent's tool result is emitted
   *  on its own conversation, which the parent's session never sees. */
  resolveNestedApproval: (convId: string, approvalId: string) => void
  handleToolResult: (
    convId: string,
    messageId: string,
    callId: string,
    result: string,
    outcome?: string,
    media?: ToolMediaResponse[],
  ) => void
  /** A tool call the automatic reviewer decided instead of the user. Arrives
   *  for calls that were never drawn as pending — nobody was asked — so it is
   *  the only event that will ever say why one of them was refused. */
  handleRedactionNotice: (convId: string, turnId: string, redactedCount: number, rules: string[]) => void
  /** A hosted session reported an incident, or a newer revision of one it
   *  already reported. Replaces by `notice_id` only when the revision is
   *  higher; a replay of what is already held changes nothing. */
  handleAcpNotice: (convId: string, notice: AcpSessionNoticeInfoResponse) => void
  handleAutoReview: (convId: string, messageId: string, callId: string, verdict: AutoReviewVerdictInfoResponse) => void
  /** A hosted agent said what an Edit/Write changed. Lands on the card
   *  whatever its status: the refinement routinely arrives after the call's
   *  result, and a reload can put it after `completed`. */
  handleToolCallDiff: (convId: string, messageId: string, callId: string, diffs: ToolCallDiffInfoResponse[]) => void
  /** The answer never landed — the backend has forgotten this request. Drops
   *  the buttons rather than leaving one that cannot work. Takes no
   *  conversation id: the approval id is a UUID, and a tool card does not know
   *  which conversation it is being rendered in. */
  /** `reason` is the backend's answer to the refused request, kept on the card
   *  so it says why rather than only that the question is over. */
  markApprovalOrphaned: (approvalId: string, reason?: string) => void
  /** An answer has been sent. Takes the question out of the queue and off
   *  whichever card was offering it, without touching the call's status — the
   *  tool is about to run, and its result is what says how it went.
   *
   *  Called rather than waited for, because for a delegated run no event will
   *  ever arrive to do it. The question is filed under the conversation it was
   *  *asked* in (the parent's, see `approval_adapter.rs`) while its result and
   *  its stop are emitted on the sub-agent's own conversation, and both
   *  `handleToolResult` and `handleStop` retire by conversation. Left to them,
   *  a delegated approval answered anywhere would sit in the queue for the rest
   *  of the session with the sidebar insisting its parent needs attention.
   *
   *  Also right for an ordinary approval, where the result *will* arrive: it
   *  can be minutes away — `run_command` — and none of that time is time
   *  anybody is being asked for anything. */
  /** Nobody answered inside the deadline, so the question is over.
   *
   *  Distinct from `retireAnsweredApproval`, which only clears the queue: that
   *  one leaves an ordinary card holding its `approval_id` because the question
   *  is still owed. Here it is not, so the card is settled too — left `pending`
   *  with no id it would draw as `requires-action`, demanding an answer that
   *  can no longer reach anybody. */
  handleApprovalExpired: (convId: string, approvalId: string) => void
  /** Remove an entry from the global attention queue immediately (e.g. while an
   *  in-flight decision from the notification stack is reaching the backend),
   *  leaving the transcript card linked to `approvalId` until the call settles. */
  dismissAttention: (approvalId: string) => void
  /** Retire an approval the backend has accepted: clear it from the attention
   *  queue, drop nested/pending ledgers, and advance the transcript card from
   *  `pending` to `approved` so switching conversations or remounting never
   *  resurrects dead Allow/Deny buttons while the tool is still running. */
  retireAnsweredApproval: (approvalId: string) => void
  /** The keyboard asking for this question to be refused; see
   *  `denyRequestApprovalId`. */
  requestDeny: (approvalId: string) => void
  /** The panel that owns the question has taken the request up. */
  consumeDenyRequest: (approvalId: string) => void
  /** Not now — move it to the end of the queue and offer the next one.
   *
   *  Deliberately not a dismissal. The question is still outstanding and the
   *  sidebar still says so; going round the queue brings it back. A queue whose
   *  only way past an item is answering it stops being usable at three items,
   *  and one where "later" meant "gone" would make a mis-click cost a turn. */
  deferAttention: (approvalId: string) => void
  /** Take a question off the floating stack without answering or deferring
   *  it. It stays in `attention`, so the inbox and the sidebar keep it. */
  ignoreOnStack: (approvalId: string) => void
  /** Rebuild the queue from the backend's live register.
   *
   *  Every entry in it was announced by an event that is not replayed, so a
   *  window that reloaded or a client that has just connected has no other way
   *  to learn about a conversation that is holding a turn open. Reconciles both
   *  ways, but only against what was queued when the request went out — events
   *  landing while it is in flight are newer than the answer. */
  loadAllPending: () => Promise<void>
  /** The request failed and is going again. Arrives before the backoff, so what
   *  it describes is the wait as well as the attempt. */
  handleRetry: (convId: string, attempt: number, max: number, delayMs: number) => void
  handleStreamReset: (convId: string, messageId: string) => void
  /** `turnId` names the run that stopped. A stop for a run this session is not
   *  showing still reloads — the transcript changed either way — but must not
   *  clear the streaming flag or the approvals of the turn that is showing. */
  handleStop: (convId: string, turnId?: string) => void
  handleCompactStart: (convId: string) => void
  /** `midTurn` marks a compaction that only rewrote the request in memory. It
   *  wrote nothing, so re-reading the transcript would return what is already
   *  on screen -- at the cost of a full snapshot of a conversation big enough
   *  to have needed compacting, in the middle of a stream. */
  handleCompactDone: (convId: string, midTurn?: boolean) => void

  setStreaming: (convId: string, value: boolean) => void
  setCompacting: (convId: string, value: boolean) => void
  setError: (convId: string, error: string | null) => void
  setClipboardError: (convId: string, error: string | null) => void
  /** The transcript read failed (a string) or succeeded (null). */
  setLoadError: (convId: string, error: string | null) => void
  setActiveTodos: (convId: string, todos: TodoArgs | null) => void
  loadActiveTodos: (convId: string) => Promise<void>
  markSeen: (convId: string) => void
  /** `null` forgets the choice, handing the panel back to the automatic policy. */
  setPanelExpanded: (convId: string, key: string, expanded: boolean | null) => void
}

export const useConversationStore = create<ConversationStore>((set, get) => ({
  conversations: [],
  activeId: null,
  projects: [],
  subAgentSteps: {},
  backgroundRunning: {},
  setBackgroundRunning: (rows) =>
    set({ backgroundRunning: Object.fromEntries(rows.map((row) => [row.conversation_id, row.running])) }),
  attention: {},
  attentionOrder: [],
  stackIgnored: {},
  denyRequestApprovalId: null,
  navigationStack: [],
  activeProjectId: null,
  sessions: {},
  watchedSessions: {},

  setActiveId: (id) => {
    // A sideways move, so the way back to wherever the reader had drilled down
    // from no longer means anything.
    set(
      produce((state: ConversationStore) => {
        state.activeId = id
        state.navigationStack = []
        if (id && state.sessions[id]) {
          state.sessions[id].lastAccessedAt = nextAccessSeq()
          state.sessions[id].ephemeral = false
        }
        evictIdleSessionsDraft(state)
      }),
    )
    if (id) get().markSeen(id)
  },

  openConversation: (id) => {
    set(
      produce((state: ConversationStore) => {
        if (state.activeId) state.navigationStack.push(state.activeId)
        state.activeId = id
        if (state.sessions[id]) {
          state.sessions[id].lastAccessedAt = nextAccessSeq()
          state.sessions[id].ephemeral = false
        }
        evictIdleSessionsDraft(state)
      }),
    )
    get().markSeen(id)
  },

  goBack: () => {
    const stack = get().navigationStack
    const to = stack[stack.length - 1]
    if (!to) return
    set(
      produce((state: ConversationStore) => {
        state.activeId = to
        state.navigationStack = state.navigationStack.slice(0, -1)
        if (state.sessions[to]) {
          state.sessions[to].lastAccessedAt = nextAccessSeq()
          state.sessions[to].ephemeral = false
        }
        evictIdleSessionsDraft(state)
      }),
    )
    get().markSeen(to)
  },

  setActiveProjectId: (id) => {
    set({ activeProjectId: id, activeId: null, navigationStack: [] })
  },

  /**
   * Rebuild from the server after a connection came back.
   *
   * Events are not replayed, so anything that happened while the socket was
   * down is simply gone — and the one that matters is `stop`. Missing it leaves
   * a session marked `streaming` for ever: the composer stays locked and the
   * transcript keeps waiting for an answer that arrived while nobody was
   * listening.
   *
   * Clearing the flag first is what makes the reload able to fix it.
   * `adoptLiveTurn` returns early when a session already claims to be
   * streaming — correct when a live stream is feeding it, wrong here, where
   * that claim is exactly the thing that cannot be trusted. Cleared, the
   * snapshot's turn records decide instead: still `running` and it comes back,
   * finished and it does not.
   */
  resyncAfterReconnect: async () => {
    const { activeId } = get()
    set(
      produce((state: ConversationStore) => {
        for (const session of Object.values(state.sessions)) {
          session.streaming = false
          session.activeTurnId = null
          session.candidateTurnId = null
        }
      }),
    )
    await get().refreshConversations()
    if (activeId) await get().loadMessages(activeId)
  },

  refreshConversations: async () => {
    // Every conversation, never a project's slice of them. The sidebar nests
    // them under their project rather than filtering to one, so a slice would
    // draw a tree with most of its branches missing.
    //
    // It also closes half of a hole several readers had: `use-turn-settings`,
    // the header title and the notification title all look the active
    // conversation up in this array, so opening one from outside the selected
    // project — the command palette reaches any of them — used to find nothing
    // and fall back to defaults. The other half, sub-agent conversations, is
    // filtered out in SQL and still missing; see the TODO in
    // `use-turn-settings.ts`.
    //
    // TODO: archived conversations are currently unreachable in the UI. There
    // is no archive/unarchive command either — `is_archived` is only ever read
    // while rendering. Both belong in one change.
    const conversations: ConversationInfoResponse[] = await api.conversations.list({
      archived: false,
      project_id: null,
    })
    set({ conversations })
    return conversations
  },

  refreshProjects: async () => {
    const projects = await api.projects.list()
    set({ projects })
  },

  ensureSession: (convId) => {
    set(
      produce((state: ConversationStore) => {
        if (!state.sessions[convId]) {
          state.sessions[convId] = defaultSession()
        } else {
          state.sessions[convId].lastAccessedAt = nextAccessSeq()
          state.sessions[convId].ephemeral = false
        }
      }),
    )
  },

  watchSession: (convId) => {
    set(
      produce((state: ConversationStore) => {
        state.watchedSessions[convId] = (state.watchedSessions[convId] ?? 0) + 1
        if (state.sessions[convId]) {
          state.sessions[convId].lastAccessedAt = nextAccessSeq()
          state.sessions[convId].ephemeral = false
        }
      }),
    )
    let released = false
    return () => {
      if (released) return
      released = true
      set(
        produce((state: ConversationStore) => {
          const next = (state.watchedSessions[convId] ?? 0) - 1
          if (next <= 0) delete state.watchedSessions[convId]
          else state.watchedSessions[convId] = next
          evictIdleSessionsDraft(state)
        }),
      )
    }
  },

  removeSession: (convId) => {
    set(
      produce((state: ConversationStore) => {
        delete state.sessions[convId]
        delete state.watchedSessions[convId]
      }),
    )
  },

  evictInactiveSessions: () => {
    set(
      produce((state: ConversationStore) => {
        evictIdleSessionsDraft(state)
      }),
    )
  },

  loadMessages: async (convId) => {
    const generation = get().sessions[convId]?.generation ?? 0
    // One request, because these four things only mean anything together. A
    // tool call with no result row is either waiting on the user, still running,
    // or was abandoned when its turn died — identical in the database, and told
    // apart only by the approvals and the turn records that came back with it.
    let snap: Awaited<ReturnType<typeof api.conversations.getSnapshot>>
    let activeShellTurnId: string | null
    try {
      ;[snap, activeShellTurnId] = await Promise.all([
        api.conversations.getSnapshot({ conversation_id: convId }),
        api.userCommands.getActive({ conversation_id: convId }),
      ])
    } catch (err) {
      console.error(`[loadMessages] failed to fetch snapshot for ${convId}:`, err)
      get().setLoadError(convId, String(err))
      return false
    }
    // Reconciled outside produce: comparing against immer drafts would pit proxy
    // references against plain ones.
    let snapshot: MessageViewModel[]
    try {
      snapshot = reconcileMessages(
        get().sessions[convId]?.messages ?? [],
        hydrateBlocks(snap.tree.messages, snap.pending_approvals, snap.turns, snap.sub_agent_runs, snap.plan_reviews),
      )
    } catch (err) {
      console.error(`[loadMessages] snapshot validation failed for ${convId}:`, err)
      get().setLoadError(convId, String(err))
      return false
    }
    let applied = false
    set(
      produce((state: ConversationStore) => {
        if (!state.sessions[convId]) {
          state.sessions[convId] = defaultSession()
        }
        const session = state.sessions[convId]
        // A turn started while the request was in flight. Its own events describe
        // the conversation better than this snapshot does, and the approvals it
        // just registered are not in there.
        if (session.generation !== generation) return
        session.messages = mergeSnapshot(session, snapshot, snap.pending_approvals)
        session.branches = indexBranches(snap.tree.branches)
        session.turns = snap.turns
        session.acpNotices = checkedAcpNotices(snap.acp_notices)
        session.activeShellTurnId = activeShellTurnId
        // Only the read's own failure. `error` is somebody's action failing,
        // and a reload is what follows one — see its declaration.
        session.loadError = null
        session.lastAccessedAt = nextAccessSeq()
        session.ephemeral = false
        adoptLiveTurn(session, snap.turns)
        applyPendingApprovals(session, snap.pending_approvals)
        applyPlanReviewAttention(state, convId, snap.plan_reviews)
        evictIdleSessionsDraft(state)
        applied = true
      }),
    )
    if (applied) usePlanReviewStore.getState().rememberSummaries(snap.plan_reviews)
    return applied
  },

  /** Show a different version of a step. The reply is the whole new path, so
   *  there is never a frame where the pagers describe messages that are no
   *  longer on screen. */
  switchBranch: async (convId, messageId) => {
    const generation = get().sessions[convId]?.generation ?? 0
    set(
      produce((state: ConversationStore) => {
        const session = state.sessions[convId]
        if (session) session.switchingBranch = true
      }),
    )
    let superseded = false
    try {
      // The switch moves the head; the snapshot afterwards is what the new path
      // actually is. Sequential rather than parallel because the second reads
      // what the first wrote — which is also what makes the window here wider
      // than anywhere else, hence the guard below.
      await api.messages.switchBranch({ conversation_id: convId, message_id: messageId })
      const snap = await api.conversations.getSnapshot({ conversation_id: convId })
      const snapshot = reconcileMessages(
        get().sessions[convId]?.messages ?? [],
        hydrateBlocks(snap.tree.messages, snap.pending_approvals, snap.turns, snap.sub_agent_runs, snap.plan_reviews),
      )
      let applied = false
      set(
        produce((state: ConversationStore) => {
          const session = state.sessions[convId]
          if (!session) return
          // A turn started across two round trips. This snapshot predates it, and
          // this path assigns outright rather than merging — so applying it would
          // not just be stale, it would delete the rows that turn has already
          // streamed in.
          if (session.generation !== generation) {
            superseded = true
            return
          }
          // Replaced outright, not merged: what is local belongs to the branch
          // being left, and splicing it in would carry messages across.
          session.messages = snapshot
          session.branches = indexBranches(snap.tree.branches)
          session.turns = snap.turns
          session.acpNotices = checkedAcpNotices(snap.acp_notices)
          adoptLiveTurn(session, snap.turns)
          applyPendingApprovals(session, snap.pending_approvals)
          applyPlanReviewAttention(state, convId, snap.plan_reviews)
          session.expandedPanels = {}
          applied = true
        }),
      )
      if (applied) usePlanReviewStore.getState().rememberSummaries(snap.plan_reviews)
    } catch (err) {
      console.error(`[switchBranch] failed for ${convId}:`, err)
      get().setError(convId, String(err))
    } finally {
      set(
        produce((state: ConversationStore) => {
          const session = state.sessions[convId]
          if (session) session.switchingBranch = false
        }),
      )
    }
    // The head really did move, so what is on screen is a path the server no
    // longer agrees with. Read it again under whatever generation is current
    // now — `loadMessages` merges, which is what a live turn needs, and takes
    // its own generation so this cannot loop.
    if (superseded) await get().loadMessages(convId)
  },

  beginTurn: (convId, turnId) => {
    set(
      produce((state: ConversationStore) => {
        if (!state.sessions[convId]) {
          state.sessions[convId] = defaultSession()
        }
        const session = state.sessions[convId]
        session.streaming = true
        session.activeTurnId = turnId
        session.retry = null
        // The guard means "a turn started while your request was in flight", and
        // this is where a turn starts. Leaving it to the first `message_start`
        // would let a reload fetched before the user sent — the one the previous
        // turn's stop kicked off, say — pass the check and land on top of the
        // bubble they have just added.
        session.generation += 1
        session.error = null
      }),
    )
  },

  abortTurn: (convId, turnId, error) => {
    set(
      produce((state: ConversationStore) => {
        const session = state.sessions[convId]
        if (!session) return
        // Somebody else's failure. The turn on screen is not the one that just
        // rejected: unlocking the composer would invite a send the backend would
        // only refuse, and writing the message would report a dead turn's error
        // against a live one.
        if (session.activeTurnId !== null && session.activeTurnId !== turnId) return
        if (error !== undefined) session.error = error
        // Refused because somebody else had the conversation, and that somebody
        // has already announced itself. The composer stays locked and the session
        // follows the turn that actually owns it — this is the answer the user is
        // about to see arriving.
        if (session.candidateTurnId) {
          session.activeTurnId = session.candidateTurnId
          session.candidateTurnId = null
          return
        }
        session.streaming = false
        session.activeTurnId = null
        session.retry = null
      }),
    )
  },

  beginShellCommand: (convId, turnId) => {
    set(
      produce((state: ConversationStore) => {
        if (!state.sessions[convId]) state.sessions[convId] = defaultSession()
        const session = state.sessions[convId]
        if (session.activeShellTurnId !== turnId) session.generation += 1
        session.activeShellTurnId = turnId
        session.error = null
      }),
    )
  },

  abortShellCommand: (convId, turnId, error) => {
    set(
      produce((state: ConversationStore) => {
        const session = state.sessions[convId]
        if (!session || session.activeShellTurnId !== turnId) return
        session.activeShellTurnId = null
        session.generation += 1
        if (error !== undefined) session.error = error
      }),
    )
  },

  finishShellCommand: (result) => {
    set(
      produce((state: ConversationStore) => {
        if (!state.sessions[result.conversation_id]) state.sessions[result.conversation_id] = defaultSession()
        const session = state.sessions[result.conversation_id]
        session.shellResultKeys ||= {}
        const resultKey = [
          result.turn_id,
          result.retry_without_sandbox ? 'retry' : 'sandbox',
          result.status,
          result.exit_code ?? '',
          result.timed_out ? 'timeout' : '',
          result.truncated ? 'truncated' : '',
          result.duration_ms,
        ].join(':')
        if (session.shellResultKeys[result.message_id] !== resultKey) {
          session.shellResultKeys[result.message_id] = resultKey
          // A finish can race the first post-reload hydrate, when this session
          // does not know the active shell id yet. The durable result is still
          // a newer fact and must invalidate that older active-id query.
          session.generation += 1
        }
        if (session.activeShellTurnId !== result.turn_id) return
        session.activeShellTurnId = null
      }),
    )
  },

  handleMessageStart: (convId, messageId, turnId, trigger, modelId) => {
    set(
      produce((state: ConversationStore) => {
        // One iteration of a delegated run. Only runs that announced themselves
        // have a key here, so ordinary turns are not counted and the map stays
        // the size of the delegations this session has seen.
        if (turnId && state.subAgentSteps[turnId] !== undefined) {
          state.subAgentSteps[turnId] += 1
        }
        if (!state.sessions[convId]) {
          const created = defaultSession()
          created.ephemeral = convId !== state.activeId && !(state.watchedSessions[convId] > 0)
          state.sessions[convId] = created
        }
        const session = state.sessions[convId]
        if (turnId && trigger) session.liveTriggers[turnId] = trigger
        // A message_start naming a turn this session is not showing does not get
        // to take the session: the id on screen may belong to a turn that is
        // still streaming, and letting this one in would hand the stop that
        // follows it the power to end that turn.
        //
        // But it is not necessarily stale either. The local id is minted before
        // the request goes out, so it may name a turn the backend has not
        // accepted — and this event may be the turn that actually holds the
        // conversation. So it is remembered, and `abortTurn` promotes it if the
        // local request comes back refused.
        //
        // The row is recorded either way: text for it may be behind it in the
        // queue, and with no row to find, `findAssistantMsg` would append that
        // text to whatever row happens to be last.
        const foreign = turnId && session.activeTurnId && session.activeTurnId !== turnId
        if (foreign) {
          session.candidateTurnId = turnId
        } else {
          session.streaming = true
          // Left alone when the event carries no id, rather than cleared: an
          // unnamed turn is not evidence that the named one ended.
          if (turnId) session.activeTurnId = turnId
          // Our own turn wrote a message, so it did get the conversation and
          // whatever was being held cannot have had it.
          session.candidateTurnId = null
          session.generation += 1
        }
        session.messages.push({
          id: messageId,
          conversation_id: convId,
          role: 'assistant',
          content: '',
          provider_id: null,
          model_id: modelId ?? null,
          input_tokens: null,
          output_tokens: null,
          cache_read_tokens: null,
          cache_write_tokens: null,
          provider_name: null,
          tool_calls: null,
          tool_call_id: null,
          sort_order: session.messages.length,
          created_at: Date.now(),
          reasoning_content: null,
          rating: null,
          is_compact_summary: false,
          sender_id: null,
          parent_id: null,
          compact_anchor_id: null,
          source: null,
          // Named, so the transcript can find where a turn nobody asked for
          // begins while it is still being written.
          turn_id: turnId ?? null,
          tool_outcome: null,
          auto_review: null,
          tool_diffs: null,
          context_items: [],
          tool_media: [],
          ttft_ms: null,
          generation_ms: null,
        })
      }),
    )
  },

  // A message from the *user* that this window did not send: a queued
  // interjection, delivered into a turn that was already running.
  //
  // The composer appends what it sends itself, so nothing else needs this — but
  // an interjection is sent by the runner, minutes after it was typed and
  // possibly from another device. Without it the agent visibly changes course
  // with nothing on screen to say why, until the conversation is reloaded.
  handleUserMessage: (convId, messageId, content) => {
    set(
      produce((state: ConversationStore) => {
        const session = state.sessions[convId]
        if (!session) return
        // The backend writes the row once and may announce it more than once —
        // a resync after a reconnect replays nothing, but `queue-updated` and
        // this can both land for the same delivery.
        if (session.messages.some((m) => m.id === messageId)) return
        session.messages.push({
          id: messageId,
          conversation_id: convId,
          role: 'user',
          content,
          provider_id: null,
          model_id: null,
          input_tokens: null,
          output_tokens: null,
          cache_read_tokens: null,
          cache_write_tokens: null,
          provider_name: null,
          tool_calls: null,
          tool_call_id: null,
          sort_order: session.messages.length,
          created_at: Date.now(),
          reasoning_content: null,
          rating: null,
          is_compact_summary: false,
          sender_id: null,
          parent_id: null,
          compact_anchor_id: null,
          source: null,
          turn_id: null,
          tool_outcome: null,
          auto_review: null,
          tool_diffs: null,
          context_items: [],
          tool_media: [],
          ttft_ms: null,
          generation_ms: null,
        })
      }),
    )
  },

  handleStreamChunks: (chunks) => {
    set((state) => applyStreamChunks(state, chunks))
  },

  handleText: (convId, messageId, content) => {
    set((state) => applyStreamChunks(state, [{ convId, messageId, type: 'text', content }]))
  },

  handleReasoning: (convId, messageId, content) => {
    set((state) => applyStreamChunks(state, [{ convId, messageId, type: 'reasoning', content }]))
  },

  handleToolCall: (convId, messageId, callId, toolName, args) => {
    set(
      produce((state: ConversationStore) => {
        const session = state.sessions[convId]
        if (!session) return
        const idx = findAssistantMsg(session.messages, messageId)
        if (idx < 0) return
        const target = session.messages[idx]
        const blocks = target._blocks ?? []
        target._blocks = blocks
        session.retry = null
        // The card may be here already. A reload that read the database after
        // this row's `tool_calls` column was written rebuilds every card in the
        // round from it, and that snapshot can be applied after this event was
        // sent and before it was handled. Pushing regardless leaves a second copy
        // that nothing will ever answer: results go to the first unanswered card
        // with the id, and the rebuilt one is always ahead of this.
        //
        // But two cards can also share an id honestly — gateways that number
        // their calls per request repeat "0" within one, and the tests below
        // hold that behaviour — so this cannot be a lookup by id. The column
        // decides instead: it is written once, with every call the round made,
        // and a row carrying it has had all of them drawn already. A row still
        // being streamed into has no column yet, which is the whole live path.
        //
        // Malformed is not the same as present: hydration would have drawn
        // nothing from it, so there is nothing here to duplicate.
        if (storedCalls(target.tool_calls)) return
        blocks.push({
          type: 'tool_call',
          data: {
            call_id: callId,
            tool_name: toolName,
            arguments: args,
            status: 'running',
          },
        })
      }),
    )
  },

  reviseToolCall: (convId, messageId, callId, toolName, args) => {
    set(
      produce((state: ConversationStore) => {
        const session = state.sessions[convId]
        if (!session) return
        const idx = findAssistantMsg(session.messages, messageId)
        if (idx < 0) return
        const target = session.messages[idx]
        // The first card with this id that has not been answered. Unanswered
        // matters: a revision arriving late must not reopen a call that has
        // already produced its result.
        const card = (target._blocks ?? []).find(
          (b) => b.type === 'tool_call' && b.data.call_id === callId && !ANSWERED.has(b.data.status),
        )
        if (card?.type !== 'tool_call') return
        card.data.tool_name = toolName
        card.data.arguments = args
      }),
    )
  },

  handleToolApproval: (
    convId,
    messageId,
    approvalId,
    callId,
    toolName,
    args,
    askedAt,
    retry,
    bubble,
    acpEscalation,
  ) => {
    const escalation = escalationOf(retry)
    set(
      produce((state: ConversationStore) => {
        // Before the session check below, and that ordering is the point: a
        // conversation nobody has opened has no session, and it is precisely
        // those conversations the queue exists for. Everything after this line
        // is about a card that may not exist.
        if (!state.attention[approvalId]) {
          state.attention[approvalId] = {
            conversationId: convId,
            approvalId,
            providerCallId: callId,
            messageId,
            toolName,
            arguments: args,
            retry: escalation,
            kind: isAskTool(toolName) ? 'ask' : 'approval',
            subConversationId: bubble?.subConversationId,
            askedAt,
          }
          state.attentionOrder.push(approvalId)
        }

        const session = state.sessions[convId]
        if (!session) return
        // An approval arrived after an in-flight `loadMessages` started; bump
        // generation so that older snapshot cannot reconcile this card away.
        session.generation += 1
        const entry: PendingApprovalEntry = {
          providerCallId: callId,
          messageId,
          originCallId: retry?.origin_call_id,
          toolName,
          retry: escalation,
        }
        if (isAskTool(toolName)) {
          session.pendingAsks[approvalId] = entry
        } else {
          session.pendingApprovals[approvalId] = entry
        }
        // A delegated run's question. It goes inside the `run_agent` card rather
        // than onto one of its own: the call it names happened in another
        // conversation, and this row has no block for it.
        if (bubble) {
          const parent = session.messages.find((m) => m.id === messageId)
          const host = (parent?._blocks ?? []).find(
            (b) => b.type === 'tool_call' && b.data.call_id === bubble.parentCallId,
          )
          if (host?.type === 'tool_call') {
            host.data.nested_approval = {
              approval_id: approvalId,
              call_id: callId,
              tool_name: toolName,
              arguments: args,
              retry: escalation,
              sub_conversation_id: bubble.subConversationId,
            }
          }
          return
        }
        // Only under the assistant row that asked, and only a card still
        // outstanding — scanning the whole transcript, which this used to do,
        // lights up every card sharing the id, and gateways that restart theirs
        // at "0" make that routine.
        //
        // Past that the two kinds of question want different cards. A first ask
        // wants one nobody has claimed, so two asks in a row land on two cards.
        // A sandbox escalation is the second question about a call that was
        // already approved and has already run: its card is claimed by
        // construction, so asking for an unclaimed one finds nothing and leaves
        // the card saying "running" while the backend waits for an answer the
        // user is never offered. Reopening the conversation used to be the only
        // way out, because hydration matches on the call id and does not care who
        // claimed it.
        const target = session.messages.find((m) => m.id === messageId)
        const card = (target?._blocks ?? []).find(
          (b) =>
            b.type === 'tool_call' &&
            b.data.call_id === callId &&
            !ANSWERED.has(b.data.status) &&
            (escalation !== undefined || (!b.data.approval_id && b.data.status !== 'pending')),
        )
        if (card?.type === 'tool_call') {
          // Whatever it was holding has been answered and acted on already — that
          // is how the call got as far as being refused. Leaving the entry would
          // keep the sidebar claiming this conversation needs attention twice.
          if (card.data.approval_id) {
            delete session.pendingApprovals[card.data.approval_id]
            delete session.pendingAsks[card.data.approval_id]
          }
          card.data.status = 'pending'
          card.data.approval_id = approvalId
          card.data.retry = escalation
          card.data.acp_escalation = acpEscalation
          return
        }
        // **Nothing matched, and a question with no card is one nobody can
        // answer** while the agent waits until the turn is stopped. Two ways
        // out, in order. The call's own card on another row, if the id it
        // holds is dead — a question can name a row the card is not on, and a
        // card left holding an answered id offers buttons that answer
        // nothing, which read as a card that flashes when pressed and stays
        // as it was. Only a dead id is replaced: a live one is another
        // question, which keeps its card. Failing that, a card drawn from the
        // question itself, on the row it names.
        const live = (id: string | undefined) =>
          id !== undefined && (id in session.pendingApprovals || id in session.pendingAsks)
        for (let i = session.messages.length - 1; i >= 0; i--) {
          const row = session.messages[i]
          const stray = (row._blocks ?? []).find(
            (b) =>
              b.type === 'tool_call' &&
              b.data.call_id === callId &&
              !ANSWERED.has(b.data.status) &&
              !live(b.data.approval_id),
          )
          if (stray?.type === 'tool_call') {
            stray.data.status = 'pending'
            stray.data.approval_id = approvalId
            stray.data.retry = escalation
            stray.data.acp_escalation = acpEscalation
            const slot = session.pendingApprovals[approvalId] ?? session.pendingAsks[approvalId]
            if (slot) slot.messageId = row.id
            return
          }
        }
        if (target) {
          target._blocks = [
            ...(target._blocks ?? []),
            approvalCard({
              provider_call_id: callId,
              tool_name: toolName,
              arguments: args,
              approval_id: approvalId,
              retry: retry ?? null,
              acp_escalation: acpEscalation ?? null,
            }),
          ]
        }
      }),
    )
  },

  handlePlanReviewEvent: (event) => {
    set(
      produce((state: ConversationStore) => {
        const session = state.sessions[event.conversation_id]
        if (session) {
          session.generation += 1
        }
        const stage = planReviewAttentionStage(event)
        if (stage === null) {
          retireAttention(state, event.review_id)
          return
        }
        const askedAt = state.attention[event.review_id]?.askedAt ?? Date.now()
        state.attention[event.review_id] = {
          approvalId: event.review_id,
          reviewId: event.review_id,
          conversationId: event.conversation_id,
          documentId: event.document_id,
          revisionId: event.revision_id,
          turnId: event.turn_id,
          stage,
          kind: 'plan_review',
          askedAt,
        }
        if (!state.attentionOrder.includes(event.review_id)) state.attentionOrder.push(event.review_id)
      }),
    )
  },

  handleSubAgentStarted: (convId, messageId, callId, run) => {
    set(
      produce((state: ConversationStore) => {
        // Seeded even when there is no session to draw into: the counter is keyed
        // by turn and read by whichever card ends up rendering, and a run whose
        // parent is not open still writes rows the moment it starts.
        state.subAgentSteps[run.turnId] = state.subAgentSteps[run.turnId] ?? 0
        const session = state.sessions[convId]
        if (!session) return
        const target = session.messages.find((m) => m.id === messageId)
        const card = (target?._blocks ?? []).find((b) => b.type === 'tool_call' && b.data.call_id === callId)
        if (card?.type === 'tool_call') {
          card.data.sub_agent = {
            conversation_id: run.conversationId,
            turn_id: run.turnId,
            kind: run.kind,
            steps: 0,
            // Just started, so running; the snapshot after the turn replaces
            // this with what the backend recorded.
            status: 'running',
          }
        }
      }),
    )
  },

  resolveNestedApproval: (convId, approvalId) => {
    set(
      produce((state: ConversationStore) => {
        retireAttention(state, approvalId)
        const session = state.sessions[convId]
        if (!session) return
        delete session.pendingApprovals[approvalId]
        delete session.pendingAsks[approvalId]
        for (const m of session.messages) {
          for (const b of m._blocks ?? []) {
            if (b.type === 'tool_call' && b.data.nested_approval?.approval_id === approvalId) {
              b.data.nested_approval = undefined
            }
          }
        }
      }),
    )
  },

  handleToolResult: (convId, messageId, callId, result, outcome, media) => {
    set(
      produce((state: ConversationStore) => {
        // Ahead of the session check, like the queueing in `handleToolApproval`
        // and for the same reason: a conversation nobody opened queued its
        // question here, and a result is the only thing that will ever retire
        // it. Matched on the pair, not the call id — provider call ids repeat.
        for (const [id, item] of Object.entries(state.attention)) {
          if (item.kind === 'plan_review') continue
          if (item.providerCallId !== callId) continue
          if (item.conversationId === convId && item.messageId === messageId) {
            retireAttention(state, id)
            continue
          }
          // Delegated: asked on the parent, result emitted on the sub-agent.
          if (item.subConversationId === convId) {
            retireAttention(state, id)
            dropNested(state, id)
          }
        }
        const session = state.sessions[convId]
        if (!session) return
        const status: ToolCallDisplay['status'] =
          outcome === 'denied' ? 'denied' : outcome === 'error' ? 'error' : 'completed'
        // Same locality rule as the approval above, and the same notion of still
        // outstanding: results arrive in the order the calls were made, so the
        // first card without an answer is the one this answers.
        const target = session.messages.find((m) => m.id === messageId)
        const card = (target?._blocks ?? []).find(
          (b) => b.type === 'tool_call' && b.data.call_id === callId && !ANSWERED.has(b.data.status),
        )
        if (card?.type === 'tool_call') {
          // Retire the entry this card was waiting on, not every entry sharing
          // the call id — a sibling call may still have one outstanding.
          if (card.data.approval_id) {
            delete session.pendingApprovals[card.data.approval_id]
            delete session.pendingAsks[card.data.approval_id]
          }
          if (card.data.nested_approval) {
            retireAttention(state, card.data.nested_approval.approval_id)
            delete session.pendingApprovals[card.data.nested_approval.approval_id]
            delete session.pendingAsks[card.data.nested_approval.approval_id]
            card.data.nested_approval = undefined
          }
          card.data.status = status
          card.data.result = result
          card.data.media = media?.length ? media : undefined
          card.data.approval_id = undefined
          // The checklist bar tracks the arguments of the last successful call;
          // a rejected one left the stored list untouched.
          if (card.data.tool_name === 'update_todos' && status === 'completed') {
            session.activeTodos = readTodoArgs(card.data.arguments)
          }
        } else {
          // No card left to update — the transcript was rebuilt without one.
          // Retire whatever was waiting on this call anyway, or the sidebar keeps
          // claiming the conversation needs attention.
          for (const [id, entry] of Object.entries(session.pendingApprovals)) {
            if (entry.messageId === messageId && entry.providerCallId === callId) {
              delete session.pendingApprovals[id]
            }
          }
          for (const [id, entry] of Object.entries(session.pendingAsks)) {
            if (entry.messageId === messageId && entry.providerCallId === callId) {
              delete session.pendingAsks[id]
            }
          }
        }
      }),
    )
  },

  handleRedactionNotice: (convId, _turnId, redactedCount, rules) => {
    set(
      produce((state: ConversationStore) => {
        const session = state.sessions[convId]
        if (!session) return
        session.redactionNotice = { redactedCount, rules }
      }),
    )
  },

  handleAcpNotice: (convId, notice) => {
    set(
      produce((state: ConversationStore) => {
        const session = state.sessions[convId]
        if (!session) return
        session.acpNotices = mergeAcpNotice(session.acpNotices, notice)
      }),
    )
  },

  handleAutoReview: (convId, messageId, callId, verdict) => {
    set(
      produce((state: ConversationStore) => {
        const session = state.sessions[convId]
        if (!session) return
        // No `ANSWERED` filter here, unlike the approval and result handlers:
        // this card was never pending. Nobody was asked, so it went straight
        // from `running` to whatever the verdict made of it, and the verdict
        // arrives before the result that will settle its status.
        const target = session.messages.find((m) => m.id === messageId)
        const card = (target?._blocks ?? []).find((b) => b.type === 'tool_call' && b.data.call_id === callId)
        if (card?.type === 'tool_call') card.data.auto_review = verdict
      }),
    )
  },

  handleToolCallDiff: (convId, messageId, callId, diffs) => {
    set(
      produce((state: ConversationStore) => {
        const session = state.sessions[convId]
        if (!session) return
        const target = session.messages.find((m) => m.id === messageId)
        const card = (target?._blocks ?? []).find((b) => b.type === 'tool_call' && b.data.call_id === callId)
        if (card?.type === 'tool_call') card.data.diffs = diffs
      }),
    )
  },

  markApprovalOrphaned: (approvalId, reason) => {
    set(
      produce((state: ConversationStore) => {
        // Unconditional, and before the loop: the loop can only reach sessions,
        // and the queue holds questions from conversations that have none.
        retireAttention(state, approvalId)
        // A card holding an id no ledger knows — the very card whose answer
        // just failed. Found by the id itself, so the failure is on screen
        // rather than the button quietly coming back as if nothing happened.
        const known = Object.values(state.sessions).some(
          (session) => approvalId in session.pendingApprovals || approvalId in session.pendingAsks,
        )
        if (!known) {
          for (const session of Object.values(state.sessions)) {
            for (const message of session.messages) {
              for (const block of message._blocks ?? []) {
                if (block.type === 'tool_call' && block.data.approval_id === approvalId) {
                  block.data.status = 'orphaned'
                  block.data.approval_id = undefined
                  if (reason !== undefined) block.data.answer_error = reason
                }
              }
            }
          }
          return
        }
        for (const session of Object.values(state.sessions)) {
          const entry = session.pendingApprovals[approvalId] ?? session.pendingAsks[approvalId]
          if (!entry) continue
          delete session.pendingApprovals[approvalId]
          delete session.pendingAsks[approvalId]
          // Written to the store rather than to the card's own state: a card that
          // only remembers this locally goes back to offering a dead button the
          // next time the transcript reloads.
          const target = session.messages.find((m) => m.id === entry.messageId)
          for (const block of target?._blocks ?? []) {
            if (block.type !== 'tool_call') continue
            if (block.data.approval_id === approvalId) {
              block.data.status = 'orphaned'
              block.data.approval_id = undefined
              if (reason !== undefined) block.data.answer_error = reason
            }
            // A delegated run's question. The card it sits in is the `run_agent`
            // call, which is not itself orphaned — only the question is, so it
            // goes and the card carries on saying what it is doing.
            if (block.data.nested_approval?.approval_id === approvalId) {
              block.data.nested_approval = undefined
            }
          }
          return
        }
      }),
    )
  },

  handleApprovalExpired: (convId, approvalId) => {
    set(
      produce((state: ConversationStore) => {
        // Ahead of the session check, like every other path that retires a
        // question: the ones that go unanswered are mostly in conversations
        // nobody has opened, so there is no session to find.
        retireAttention(state, approvalId)
        dropNested(state, approvalId)

        const session = state.sessions[convId]
        if (!session) return
        // Unlike `retireAnsweredApproval`, this *does* settle the card. That
        // one deliberately leaves an ordinary card holding its `approval_id`,
        // because the question is still owed and only the notification is going away.
        // Here the question is over: leaving the id behind would keep the card
        // at `pending`, which draws as `requires-action` — a demand for an
        // answer with no way left to give one.
        const entry = session.pendingApprovals[approvalId] ?? session.pendingAsks[approvalId]
        delete session.pendingApprovals[approvalId]
        delete session.pendingAsks[approvalId]
        const target = entry ? session.messages.find((m) => m.id === entry.messageId) : undefined
        for (const block of target?._blocks ?? []) {
          if (block.type !== 'tool_call') continue
          if (block.data.approval_id === approvalId) {
            block.data.status = 'orphaned'
            block.data.approval_id = undefined
          }
        }
      }),
    )
  },

  requestDeny: (approvalId) => {
    set({ denyRequestApprovalId: approvalId })
  },

  consumeDenyRequest: (approvalId) => {
    set((state) => (state.denyRequestApprovalId === approvalId ? { denyRequestApprovalId: null } : state))
  },

  dismissAttention: (approvalId) => {
    set(
      produce((state: ConversationStore) => {
        retireAttention(state, approvalId)
      }),
    )
  },

  retireAnsweredApproval: (approvalId) => {
    set(
      produce((state: ConversationStore) => {
        retireAttention(state, approvalId)
        dropNested(state, approvalId)
        for (const session of Object.values(state.sessions)) {
          delete session.pendingApprovals[approvalId]
          delete session.pendingAsks[approvalId]
          for (const message of session.messages) {
            for (const block of message._blocks ?? []) {
              if (block.type === 'tool_call' && block.data.approval_id === approvalId) {
                if (block.data.status === 'pending') block.data.status = 'approved'
                block.data.approval_id = undefined
                block.data.retry = undefined
                block.data.acp_escalation = undefined
              }
            }
          }
        }
      }),
    )
  },

  deferAttention: (approvalId) => {
    set(
      produce((state: ConversationStore) => {
        if (!state.attention[approvalId]) return
        state.attentionOrder = [...state.attentionOrder.filter((id) => id !== approvalId), approvalId]
      }),
    )
  },

  ignoreOnStack: (approvalId) => {
    set(
      produce((state: ConversationStore) => {
        // An id that has already been answered has nothing left to hide, and
        // recording it would leave an entry no retirement will ever clear.
        if (!state.attention[approvalId]) return
        state.stackIgnored[approvalId] = true
      }),
    )
  },

  loadAllPending: async () => {
    // What the answer is allowed to have an opinion about. Anything queued after
    // this line is newer than the register that is about to be read, and being
    // absent from it says nothing.
    const current = get()
    const asked = new Set(current.attentionOrder.filter((id) => current.attention[id]?.kind !== 'plan_review'))
    const rows = await api.approvals.listPending().catch(() => null)
    // A queue that cannot be fetched is left as it is. Emptying it here would
    // turn one failed call into a set of questions nobody is told about, and the
    // events that filled it were right when they arrived.
    if (!rows) return
    set(
      produce((state: ConversationStore) => {
        for (const row of rows) {
          if (state.attention[row.approval_id]) continue
          state.attention[row.approval_id] = {
            conversationId: row.conversation_id,
            approvalId: row.approval_id,
            providerCallId: row.provider_call_id,
            messageId: row.assistant_message_id,
            toolName: row.tool_name,
            arguments: row.arguments,
            retry: escalationOf(row.retry),
            kind: isAskTool(row.tool_name) ? 'ask' : 'approval',
            subConversationId: row.sub_conversation_id ?? undefined,
            askedAt: row.asked_at,
          }
          state.attentionOrder.push(row.approval_id)
        }
        // The answer *is* the register, so anything it does not mention has no
        // turn waiting on it — its turn ended while nothing was listening, which
        // is the state this call exists to reconcile. Restricted to what was
        // already queued when the request went out: an approval that arrived
        // while it was in flight is younger than the answer, and deleting it
        // here would drop a live question every time a reconnect raced an event.
        const live = new Set(rows.map((r) => r.approval_id))
        for (const id of Object.keys(state.attention)) {
          if (asked.has(id) && !live.has(id)) retireAttention(state, id)
        }
      }),
    )
  },

  setActiveTodos: (convId, todos) => {
    set(
      produce((state: ConversationStore) => {
        const session = state.sessions[convId]
        if (session) session.activeTodos = todos
      }),
    )
  },

  // The streamed tool events are gone after a reload or a conversation switch,
  // so the bar comes back from the database instead.
  loadActiveTodos: async (convId) => {
    // Declared without an initialiser: the catch returns, so the only way to
    // reach the use below is through the successful assignment.
    let view: TodoInfoResponse | null
    const setTodosError = (todosError: string | null) =>
      set(
        produce((state: ConversationStore) => {
          if (!state.sessions[convId]) {
            if (todosError === null) return
            state.sessions[convId] = defaultSession()
          }
          state.sessions[convId].todosError = todosError
        }),
      )
    try {
      view = await api.todos.get({ conversation_id: convId })
    } catch (err) {
      // The bar keeps whatever it was showing — a checklist that vanished on a
      // failed read would look finished — and the reason is put beside it.
      setTodosError(String(err))
      return
    }
    setTodosError(null)
    get().setActiveTodos(convId, view ? { title: view.list.title, todos: toDrafts(view.items) } : null)
  },

  handleRetry: (convId, attempt, max, delayMs) => {
    set(
      produce((state: ConversationStore) => {
        const session = state.sessions[convId]
        // Not scoped to a turn: the event names the assistant row, and a session
        // that is not showing that row is not showing the header this appears in
        // either. The next thing to happen on any turn clears it.
        if (session) session.retry = { attempt, max, delayMs }
      }),
    )
  },

  handleStreamReset: (convId, messageId) => {
    set(
      produce((state: ConversationStore) => {
        const session = state.sessions[convId]
        if (!session) return
        const idx = findAssistantMsg(session.messages, messageId)
        if (idx < 0) return
        const target = session.messages[idx]
        target.content = ''
        target._blocks = undefined
      }),
    )
  },

  handleStop: (convId, turnId) => {
    const session0 = get().sessions[convId]
    const generation = session0?.generation ?? 0
    // A stop for a run this session never started, or started and moved past.
    // The transcript still changed, so the reload below runs — but the turn on
    // screen is somebody else's and its streaming state is not ours to clear.
    // An id-less stop is always ours: the backend sends one when a turn dies
    // before writing anything, and refusing it would leave the composer
    // disabled for good.
    const mine = !turnId || !session0?.activeTurnId || session0.activeTurnId === turnId
    set(
      produce((state: ConversationStore) => {
        // The turn is over, so nothing is listening for this conversation's
        // questions any more — including the ones queued for a conversation
        // with no session, which the block below cannot reach. `mine` is always
        // true without a session: there is no turn on screen for the stop to
        // belong to somebody else than.
        if (mine) {
          for (const [id, item] of Object.entries(state.attention)) {
            if (item.kind === 'plan_review') continue
            if (item.conversationId === convId || item.subConversationId === convId) {
              retireAttention(state, id)
              dropNested(state, id)
            }
          }
        }
        const session = state.sessions[convId]
        if (!session) return
        if (!mine) {
          // A turn that was being held in case the local one turned out not to
          // own the conversation. It has ended, so there is nothing to hand over
          // to; the reload below still runs, because the transcript changed.
          if (turnId && session.candidateTurnId === turnId) session.candidateTurnId = null
          return
        }
        // The local turn ended before it ever wrote a message, and another turn
        // announced itself while it was in flight. Same handover as a refusal:
        // that one has the conversation and the composer stays locked.
        if (session.candidateTurnId) {
          session.activeTurnId = session.candidateTurnId
          session.candidateTurnId = null
          return
        }
        session.streaming = false
        session.activeTurnId = null
        session.retry = null
        // The turn is over, so nothing is listening for these answers any more.
        // Clearing the entries without touching the cards used to leave a pair of
        // buttons that looked live and did nothing when pressed.
        for (const [id, entry] of [
          ...Object.entries(session.pendingApprovals),
          ...Object.entries(session.pendingAsks),
        ]) {
          const target = session.messages.find((m) => m.id === entry.messageId)
          for (const block of target?._blocks ?? []) {
            if (block.type !== 'tool_call') continue
            if (block.data.approval_id === id) {
              block.data.status = 'orphaned'
              block.data.approval_id = undefined
            }
            if (block.data.nested_approval?.approval_id === id) {
              block.data.nested_approval = undefined
            }
          }
        }
        for (const m of session.messages) {
          for (const block of m._blocks ?? []) {
            if (block.type !== 'tool_call') continue
            if (block.data.approval_id || block.data.status === 'approved') {
              block.data.status = 'orphaned'
              block.data.approval_id = undefined
            }
            if (block.data.nested_approval) {
              dropNested(state, block.data.nested_approval.approval_id)
              retireAttention(state, block.data.nested_approval.approval_id)
              block.data.nested_approval = undefined
            }
          }
        }
        session.pendingApprovals = {}
        session.pendingAsks = {}
        if (convId !== state.activeId) {
          session.fulfilledUnseen = true
        }
      }),
    )
    // Decide whether anyone is actively looking at this conversation. Ephemeral
    // background runs (like finished delegated sub-agents) and off-screen
    // conversations do not need an immediate full-transcript snapshot reload —
    // opening them later calls `loadMessages`.
    let shouldReload = true
    set(
      produce((state: ConversationStore) => {
        const session = state.sessions[convId]
        if (!session) {
          shouldReload = false
          return
        }
        const observed =
          convId === state.activeId ||
          (state.watchedSessions[convId] ?? 0) > 0 ||
          (!session.ephemeral && state.activeId === null)
        if (session.ephemeral && !observed) {
          shouldReload = false
          const isTopLevel = state.conversations.some((c) => c.id === convId)
          if (isTopLevel) clearSessionPayload(session)
          else delete state.sessions[convId]
          return
        }
        if (!observed) {
          shouldReload = false
          evictIdleSessionsDraft(state)
        }
      }),
    )
    if (!shouldReload) return
    // The whole snapshot, not just the messages: a turn that regenerated an
    // answer has just created a branch point, and the pager for it has to
    // appear now rather than the next time the conversation is opened. The turn
    // records matter here more than anywhere — this is the moment a turn ends,
    // and how it ended is what says whether the calls above are abandoned or
    // were simply never going to be answered by anyone.
    api.conversations
      .getSnapshot({ conversation_id: convId })
      .then((snap) => {
        const snapshot = reconcileMessages(
          get().sessions[convId]?.messages ?? [],
          hydrateBlocks(snap.tree.messages, snap.pending_approvals, snap.turns, snap.sub_agent_runs, snap.plan_reviews),
        )
        let applied = false
        set(
          produce((state: ConversationStore) => {
            const session = state.sessions[convId]
            if (!session) return
            // A new stream started while this snapshot was in flight; its own stop
            // handler will reload, so applying the stale snapshot would clobber it.
            if (session.generation !== generation) return
            session.messages = mergeSnapshot(session, snapshot, snap.pending_approvals)
            session.branches = indexBranches(snap.tree.branches)
            session.turns = snap.turns
            session.acpNotices = checkedAcpNotices(snap.acp_notices)
            applyPendingApprovals(session, snap.pending_approvals)
            applyPlanReviewAttention(state, convId, snap.plan_reviews)
            applied = true
          }),
        )
        if (applied) usePlanReviewStore.getState().rememberSummaries(snap.plan_reviews)
      })
      .catch((err) => {
        console.error(`[handleStop] snapshot reload failed for ${convId}:`, err)
        get().setLoadError(convId, String(err))
      })
  },

  handleCompactStart: (convId) => {
    set(
      produce((state: ConversationStore) => {
        const session = state.sessions[convId]
        if (session) session.compacting = true
      }),
    )
  },

  handleCompactDone: (convId, midTurn) => {
    if (midTurn) {
      set(
        produce((state: ConversationStore) => {
          const session = state.sessions[convId]
          if (session) session.compacting = false
        }),
      )
      return
    }
    const generation = get().sessions[convId]?.generation ?? 0
    api.conversations
      .getSnapshot({ conversation_id: convId })
      .then((snap) => {
        const snapshot = reconcileMessages(
          get().sessions[convId]?.messages ?? [],
          hydrateBlocks(snap.tree.messages, snap.pending_approvals, snap.turns, snap.sub_agent_runs, snap.plan_reviews),
        )
        let applied = false
        set(
          produce((state: ConversationStore) => {
            const session = state.sessions[convId]
            if (!session) return
            session.compacting = false
            // A stream may have advanced while this snapshot was in flight; merge
            // instead of clobbering, and skip entirely if a newer turn superseded it.
            if (session.generation !== generation) return
            session.messages = mergeSnapshot(session, snapshot, snap.pending_approvals)
            session.branches = indexBranches(snap.tree.branches)
            session.turns = snap.turns
            session.acpNotices = checkedAcpNotices(snap.acp_notices)
            applyPlanReviewAttention(state, convId, snap.plan_reviews)
            applied = true
          }),
        )
        if (applied) usePlanReviewStore.getState().rememberSummaries(snap.plan_reviews)
      })
      .catch((err) => {
        console.error(`[handleCompactDone] snapshot reload failed for ${convId}:`, err)
        set(
          produce((state: ConversationStore) => {
            const session = state.sessions[convId]
            if (!session) return
            session.compacting = false
            session.loadError = String(err)
          }),
        )
      })
  },

  setStreaming: (convId, value) => {
    set(
      produce((state: ConversationStore) => {
        if (!state.sessions[convId]) {
          state.sessions[convId] = defaultSession()
        }
        state.sessions[convId].streaming = value
        // Turning streaming off by hand — a request that failed before the turn
        // ever started — must not leave an id behind, or the next stop would be
        // measured against a run that no longer exists.
        if (!value) {
          state.sessions[convId].activeTurnId = null
          state.sessions[convId].candidateTurnId = null
        }
      }),
    )
  },

  setCompacting: (convId, value) => {
    set(
      produce((state: ConversationStore) => {
        if (state.sessions[convId]) {
          state.sessions[convId].compacting = value
        }
      }),
    )
  },

  // Both create the session rather than dropping the message when there is
  // none: a failure reported before `ensureSession` ran would otherwise be lost
  // without a trace, which is the whole thing these exist to prevent.
  setClipboardError: (convId, error) => {
    set(
      produce((state: ConversationStore) => {
        if (!state.sessions[convId]) {
          if (error === null) return
          state.sessions[convId] = defaultSession()
        }
        state.sessions[convId].clipboardError = error
      }),
    )
  },

  setError: (convId, error) => {
    set(
      produce((state: ConversationStore) => {
        if (!state.sessions[convId]) {
          if (error === null) return
          state.sessions[convId] = defaultSession()
        }
        state.sessions[convId].error = error
      }),
    )
  },

  setLoadError: (convId, error) => {
    set(
      produce((state: ConversationStore) => {
        if (!state.sessions[convId]) {
          if (error === null) return
          state.sessions[convId] = defaultSession()
        }
        state.sessions[convId].loadError = error
      }),
    )
  },

  markSeen: (convId) => {
    set(
      produce((state: ConversationStore) => {
        if (state.sessions[convId]) {
          state.sessions[convId].fulfilledUnseen = false
        }
      }),
    )
  },

  setPanelExpanded: (convId, key, expanded) => {
    set(
      produce((state: ConversationStore) => {
        const session = state.sessions[convId]
        if (!session) return
        if (expanded === null) delete session.expandedPanels[key]
        else session.expandedPanels[key] = expanded
      }),
    )
  },
}))
