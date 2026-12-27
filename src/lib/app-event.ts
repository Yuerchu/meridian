import { parseChatStreamEvent } from '@/lib/chat-stream-event'
import { assertDecimal, type DecimalString } from '@/lib/decimal'
import type {
  AcpAuthMethodInfoResponse,
  ChatStreamEvent,
  PlanReviewStatus,
  SandboxBackend,
  UserCommandEvent,
  UserCommandResultResponse,
  VaultSessionStateKindResponse,
  VoiceAssistHudStateResponse,
} from '@/types'

export interface ConversationUpdatedEvent {
  conversation_id: string
}

/** A board card changed; `null` asks for the whole board to be read again. */
export interface BoardUpdatedEvent {
  task_id: string | null
}

export interface QueueUpdatedEvent {
  conversation_id: string
  delivered: boolean
}

/** A conversation's background tasks changed. Only an invalidation key: the
 *  list is read back with `listBackgroundTasks`. */
export interface BackgroundTasksUpdatedEvent {
  conversation_id: string
}

export type CompactTrigger = 'manual' | 'threshold' | 'api_error' | 'cache_expiry'
export type CompactOutcome = 'completed' | 'fallback' | 'failed'

export interface CompactStartEvent {
  conversation_id: string
  mid_turn: boolean
  trigger: CompactTrigger
}

export interface CompactDoneEvent {
  conversation_id: string
  mid_turn: boolean
  trigger: CompactTrigger
  outcome: CompactOutcome
  tokens_reclaimed: number | null
  error: string | null
}

export type VoiceModelDownloadEvent = {
  type: 'progress'
  downloaded: number
  total: number | null
}

export type VoiceModelDownloadDoneEvent =
  { type: 'completed' } | { type: 'cancelled' } | { type: 'failed'; error: string }

export interface WindowInsetsEvent {
  top: number
  right: number
  bottom: number
  left: number
  ime_bottom: number
}

export type RemoteResyncEvent = Record<string, never>

export interface PlanReviewEvent {
  review_id: string
  conversation_id: string
  document_id: string
  revision_id: string
  turn_id: string
  status: PlanReviewStatus
  lock_version: number
}

export interface MediaGenerationUpdatedEvent {
  generation_id: string
  capability_domain: 'image_gen' | 'video_gen'
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'
  progress_pct: number | null
  error_message: string | null
}

export interface AcpAuthRequiredEvent {
  agent_id: string
  agent_name: string
  conversation_id: string | null
  methods: AcpAuthMethodInfoResponse[]
  supports_logout: boolean
  supports_terminal_auth: boolean
}

export type AcpTerminalAuthEvent =
  | {
      kind: 'output'
      auth_session_id: string
      data: string
    }
  | {
      kind: 'exited'
      auth_session_id: string
      exit_code: number | null
      success: boolean
      error: string | null
    }

export interface CreditsUpdatedEvent {
  user_id: string
  currency: string
  sale_balance: DecimalString
  transaction_id: string | null
  updated_at: number
}

export interface VoicePeakEvent {
  peak: number
}

export interface VaultStateChangedEvent {
  state: VaultSessionStateKindResponse
  lock_reason: string | null
  recovery_reason: string | null
}

export interface AppEventPayloadMap {
  'chat-stream': ChatStreamEvent
  'conversation-updated': ConversationUpdatedEvent
  'queue-updated': QueueUpdatedEvent
  'board-updated': BoardUpdatedEvent
  'background-tasks-updated': BackgroundTasksUpdatedEvent
  'compact-start': CompactStartEvent
  'compact-done': CompactDoneEvent
  'user-command': UserCommandEvent
  'voice-model-download': VoiceModelDownloadEvent
  'voice-model-download-done': VoiceModelDownloadDoneEvent
  'voice-peak': VoicePeakEvent
  'voice-assist-state': VoiceAssistHudStateResponse
  'insets-changed': WindowInsetsEvent
  'remote-resync': RemoteResyncEvent
  'plan-review-requested': PlanReviewEvent
  'plan-review-updated': PlanReviewEvent
  'media-generation-updated': MediaGenerationUpdatedEvent
  'acp-auth-required': AcpAuthRequiredEvent
  'acp-terminal-auth': AcpTerminalAuthEvent
  'credits-updated': CreditsUpdatedEvent
  'vault-state-changed': VaultStateChangedEvent
}

export type AppEventChannel = keyof AppEventPayloadMap

function exactObject(value: unknown, keys: readonly string[], label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${label} must be an object`)
  }
  const object = value as Record<string, unknown>
  const actual = Object.keys(object).sort()
  const expected = [...keys].sort()
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    throw new Error(`${label} must contain exactly: ${expected.join(', ')}`)
  }
  return object
}

function stringValue(value: unknown, label: string): string {
  if (typeof value !== 'string') throw new Error(`${label} must be a string`)
  return value
}

function booleanValue(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') throw new Error(`${label} must be a boolean`)
  return value
}

function integerValue(value: unknown, label: string, minimum: number): number {
  if (!Number.isSafeInteger(value) || (value as number) < minimum) {
    throw new Error(`${label} must be a safe integer greater than or equal to ${minimum}`)
  }
  return value as number
}

function nullableInteger(value: unknown, label: string, minimum: number): number | null {
  return value === null ? null : integerValue(value, label, minimum)
}

function nullableString(value: unknown, label: string): string | null {
  return value === null ? null : stringValue(value, label)
}

function nonnegativeFiniteNumber(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(`${label} must be a finite number greater than or equal to 0`)
  }
  return value
}

function enumValue<const T extends readonly string[]>(value: unknown, values: T, label: string): T[number] {
  if (typeof value !== 'string' || !(values as readonly string[]).includes(value)) {
    throw new Error(`${label} must be one of: ${values.join(', ')}`)
  }
  return value as T[number]
}

export function parseConversationUpdatedEvent(value: unknown): ConversationUpdatedEvent {
  const event = exactObject(value, ['conversation_id'], 'conversation-updated payload')
  return { conversation_id: stringValue(event.conversation_id, 'conversation-updated payload.conversation_id') }
}

export function parseQueueUpdatedEvent(value: unknown): QueueUpdatedEvent {
  const event = exactObject(value, ['conversation_id', 'delivered'], 'queue-updated payload')
  return {
    conversation_id: stringValue(event.conversation_id, 'queue-updated payload.conversation_id'),
    delivered: booleanValue(event.delivered, 'queue-updated payload.delivered'),
  }
}

export function parseBoardUpdatedEvent(value: unknown): BoardUpdatedEvent {
  const event = exactObject(value, ['task_id'], 'board-updated payload')
  return { task_id: nullableString(event.task_id, 'board-updated payload.task_id') }
}

export function parseBackgroundTasksUpdatedEvent(value: unknown): BackgroundTasksUpdatedEvent {
  const event = exactObject(value, ['conversation_id'], 'background-tasks-updated payload')
  return { conversation_id: stringValue(event.conversation_id, 'background-tasks-updated payload.conversation_id') }
}

export function parseCompactStartEvent(value: unknown): CompactStartEvent {
  const event = exactObject(value, ['conversation_id', 'mid_turn', 'trigger'], 'compact-start payload')
  return {
    conversation_id: stringValue(event.conversation_id, 'compact-start payload.conversation_id'),
    mid_turn: booleanValue(event.mid_turn, 'compact-start payload.mid_turn'),
    trigger: enumValue(
      event.trigger,
      ['manual', 'threshold', 'api_error', 'cache_expiry'] as const,
      'compact-start payload.trigger',
    ),
  }
}

export function parseCompactDoneEvent(value: unknown): CompactDoneEvent {
  const event = exactObject(
    value,
    ['conversation_id', 'mid_turn', 'trigger', 'outcome', 'tokens_reclaimed', 'error'],
    'compact-done payload',
  )
  const outcome = enumValue(event.outcome, ['completed', 'fallback', 'failed'] as const, 'compact-done payload.outcome')
  const error = nullableString(event.error, 'compact-done payload.error')
  if (outcome === 'completed' && error !== null) {
    throw new Error('compact-done payload.error must be null when outcome is completed')
  }
  if (outcome !== 'completed' && error === null) {
    throw new Error(`compact-done payload.error must be a string when outcome is ${outcome}`)
  }
  return {
    conversation_id: stringValue(event.conversation_id, 'compact-done payload.conversation_id'),
    mid_turn: booleanValue(event.mid_turn, 'compact-done payload.mid_turn'),
    trigger: enumValue(
      event.trigger,
      ['manual', 'threshold', 'api_error', 'cache_expiry'] as const,
      'compact-done payload.trigger',
    ),
    outcome,
    tokens_reclaimed: nullableInteger(event.tokens_reclaimed, 'compact-done payload.tokens_reclaimed', 0),
    error,
  }
}

function parseUserCommandResult(value: unknown): UserCommandResultResponse {
  const result = exactObject(
    value,
    [
      'conversation_id',
      'turn_id',
      'message_id',
      'status',
      'stdout',
      'stderr',
      'exit_code',
      'timed_out',
      'truncated',
      'sandbox',
      'duration_ms',
      'cwd',
      'host',
      'error',
      'can_retry_without_sandbox',
      'retry_without_sandbox',
    ],
    'user-command finish result',
  )
  const sandbox =
    result.sandbox === null
      ? null
      : enumValue(
          result.sandbox,
          ['host', 'windows_restricted_token', 'container'] as const,
          'user-command finish result.sandbox',
        )
  return {
    conversation_id: stringValue(result.conversation_id, 'user-command finish result.conversation_id'),
    turn_id: stringValue(result.turn_id, 'user-command finish result.turn_id'),
    message_id: stringValue(result.message_id, 'user-command finish result.message_id'),
    status: enumValue(
      result.status,
      ['completed', 'sandbox_denied', 'settings_unreadable', 'timed_out', 'cancelled', 'failed', 'in_doubt'] as const,
      'user-command finish result.status',
    ),
    stdout: stringValue(result.stdout, 'user-command finish result.stdout'),
    stderr: stringValue(result.stderr, 'user-command finish result.stderr'),
    exit_code: nullableInteger(result.exit_code, 'user-command finish result.exit_code', -2_147_483_648),
    timed_out: booleanValue(result.timed_out, 'user-command finish result.timed_out'),
    truncated: booleanValue(result.truncated, 'user-command finish result.truncated'),
    sandbox: sandbox as SandboxBackend | null,
    duration_ms: integerValue(result.duration_ms, 'user-command finish result.duration_ms', 0),
    cwd: stringValue(result.cwd, 'user-command finish result.cwd'),
    host: stringValue(result.host, 'user-command finish result.host'),
    error: nullableString(result.error, 'user-command finish result.error'),
    can_retry_without_sandbox: booleanValue(
      result.can_retry_without_sandbox,
      'user-command finish result.can_retry_without_sandbox',
    ),
    retry_without_sandbox: booleanValue(
      result.retry_without_sandbox,
      'user-command finish result.retry_without_sandbox',
    ),
  }
}

export function parseUserCommandEvent(value: unknown): UserCommandEvent {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('user-command payload must be an object')
  }
  const type = enumValue(
    (value as Record<string, unknown>).type,
    ['start', 'finish'] as const,
    'user-command payload.type',
  )
  if (type === 'start') {
    const event = exactObject(
      value,
      ['type', 'conversation_id', 'turn_id', 'message_id', 'cwd', 'host', 'retry_without_sandbox'],
      'user-command start payload',
    )
    return {
      type,
      conversation_id: stringValue(event.conversation_id, 'user-command start payload.conversation_id'),
      turn_id: stringValue(event.turn_id, 'user-command start payload.turn_id'),
      message_id: stringValue(event.message_id, 'user-command start payload.message_id'),
      cwd: stringValue(event.cwd, 'user-command start payload.cwd'),
      host: stringValue(event.host, 'user-command start payload.host'),
      retry_without_sandbox: booleanValue(
        event.retry_without_sandbox,
        'user-command start payload.retry_without_sandbox',
      ),
    }
  }
  const event = exactObject(value, ['type', 'result'], 'user-command finish payload')
  return { type, result: parseUserCommandResult(event.result) }
}

export function parseVoiceModelDownloadEvent(value: unknown): VoiceModelDownloadEvent {
  const event = exactObject(value, ['type', 'downloaded', 'total'], 'voice-model-download payload')
  const type = enumValue(event.type, ['progress'] as const, 'voice-model-download payload.type')
  return {
    type,
    downloaded: integerValue(event.downloaded, 'voice-model-download payload.downloaded', 0),
    total: nullableInteger(event.total, 'voice-model-download payload.total', 0),
  }
}

export function parseVoiceModelDownloadDoneEvent(value: unknown): VoiceModelDownloadDoneEvent {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('voice-model-download-done payload must be an object')
  }
  const type = enumValue(
    (value as Record<string, unknown>).type,
    ['completed', 'cancelled', 'failed'] as const,
    'voice-model-download-done payload.type',
  )
  if (type === 'failed') {
    const event = exactObject(value, ['type', 'error'], 'voice-model-download-done failed payload')
    return { type, error: stringValue(event.error, 'voice-model-download-done failed payload.error') }
  }
  exactObject(value, ['type'], `voice-model-download-done ${type} payload`)
  return { type }
}

export function parseWindowInsetsEvent(value: unknown): WindowInsetsEvent {
  const event = exactObject(value, ['top', 'right', 'bottom', 'left', 'ime_bottom'], 'insets-changed payload')
  return {
    top: nonnegativeFiniteNumber(event.top, 'insets-changed payload.top'),
    right: nonnegativeFiniteNumber(event.right, 'insets-changed payload.right'),
    bottom: nonnegativeFiniteNumber(event.bottom, 'insets-changed payload.bottom'),
    left: nonnegativeFiniteNumber(event.left, 'insets-changed payload.left'),
    ime_bottom: nonnegativeFiniteNumber(event.ime_bottom, 'insets-changed payload.ime_bottom'),
  }
}

export function parseRemoteResyncEvent(value: unknown): RemoteResyncEvent {
  exactObject(value, [], 'remote-resync payload')
  return {}
}

export function parsePlanReviewEvent(value: unknown, channel = 'plan-review'): PlanReviewEvent {
  const event = exactObject(
    value,
    ['review_id', 'conversation_id', 'document_id', 'revision_id', 'turn_id', 'status', 'lock_version'],
    `${channel} payload`,
  )
  return {
    review_id: stringValue(event.review_id, `${channel} payload.review_id`),
    conversation_id: stringValue(event.conversation_id, `${channel} payload.conversation_id`),
    document_id: stringValue(event.document_id, `${channel} payload.document_id`),
    revision_id: stringValue(event.revision_id, `${channel} payload.revision_id`),
    turn_id: stringValue(event.turn_id, `${channel} payload.turn_id`),
    status: enumValue(
      event.status,
      ['pending', 'approved', 'changes_requested', 'orphaned'] as const,
      `${channel} payload.status`,
    ),
    lock_version: integerValue(event.lock_version, `${channel} payload.lock_version`, 0),
  }
}

export function parseMediaGenerationUpdatedEvent(value: unknown): MediaGenerationUpdatedEvent {
  const event = exactObject(
    value,
    ['generation_id', 'capability_domain', 'status', 'progress_pct', 'error_message'],
    'media-generation-updated payload',
  )
  return {
    generation_id: stringValue(event.generation_id, 'media-generation-updated payload.generation_id'),
    capability_domain: enumValue(
      event.capability_domain,
      ['image_gen', 'video_gen'] as const,
      'media-generation-updated payload.capability_domain',
    ),
    status: enumValue(
      event.status,
      ['queued', 'running', 'succeeded', 'failed', 'cancelled'] as const,
      'media-generation-updated payload.status',
    ),
    progress_pct: nullableInteger(event.progress_pct, 'media-generation-updated payload.progress_pct', 0),
    error_message: nullableString(event.error_message, 'media-generation-updated payload.error_message'),
  }
}

function stringArray(value: unknown, label: string): string[] {
  if (!Array.isArray(value)) throw new Error(`${label} must be an array`)
  return value.map((item, idx) => stringValue(item, `${label}[${idx}]`))
}

function stringRecord(value: unknown, label: string): Record<string, string> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${label} must be an object`)
  }
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = stringValue(v, `${label}.${k}`)
  }
  return out
}

function parseAcpAuthMethod(value: unknown, label: string): AcpAuthMethodInfoResponse {
  const item = exactObject(
    value,
    ['id', 'name', 'description', 'method_type', 'args', 'env', 'sensitive_env_keys'],
    label,
  )
  return {
    id: stringValue(item.id, `${label}.id`),
    name: stringValue(item.name, `${label}.name`),
    description: nullableString(item.description, `${label}.description`),
    method_type: enumValue(item.method_type, ['agent', 'terminal'] as const, `${label}.method_type`),
    args: stringArray(item.args, `${label}.args`),
    env: stringRecord(item.env, `${label}.env`),
    sensitive_env_keys: stringArray(item.sensitive_env_keys, `${label}.sensitive_env_keys`),
  }
}

export function parseAcpAuthRequiredEvent(value: unknown): AcpAuthRequiredEvent {
  const event = exactObject(
    value,
    ['agent_id', 'agent_name', 'conversation_id', 'methods', 'supports_logout', 'supports_terminal_auth'],
    'acp-auth-required payload',
  )
  if (!Array.isArray(event.methods)) {
    throw new Error('acp-auth-required payload.methods must be an array')
  }
  return {
    agent_id: stringValue(event.agent_id, 'acp-auth-required payload.agent_id'),
    agent_name: stringValue(event.agent_name, 'acp-auth-required payload.agent_name'),
    conversation_id: nullableString(event.conversation_id, 'acp-auth-required payload.conversation_id'),
    methods: event.methods.map((item, idx) => parseAcpAuthMethod(item, `acp-auth-required payload.methods[${idx}]`)),
    supports_logout: booleanValue(event.supports_logout, 'acp-auth-required payload.supports_logout'),
    supports_terminal_auth: booleanValue(
      event.supports_terminal_auth,
      'acp-auth-required payload.supports_terminal_auth',
    ),
  }
}

export function parseAcpTerminalAuthEvent(value: unknown): AcpTerminalAuthEvent {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('acp-terminal-auth payload must be an object')
  }
  const kind = (value as Record<string, unknown>).kind
  if (kind === 'output') {
    const event = exactObject(value, ['kind', 'auth_session_id', 'data'], 'acp-terminal-auth output payload')
    return {
      kind: 'output',
      auth_session_id: stringValue(event.auth_session_id, 'acp-terminal-auth payload.auth_session_id'),
      data: stringValue(event.data, 'acp-terminal-auth payload.data'),
    }
  }
  if (kind === 'exited') {
    const event = exactObject(
      value,
      ['kind', 'auth_session_id', 'exit_code', 'success', 'error'],
      'acp-terminal-auth exited payload',
    )
    return {
      kind: 'exited',
      auth_session_id: stringValue(event.auth_session_id, 'acp-terminal-auth payload.auth_session_id'),
      exit_code:
        event.exit_code === null
          ? null
          : integerValue(event.exit_code, 'acp-terminal-auth payload.exit_code', -2147483648),
      success: booleanValue(event.success, 'acp-terminal-auth payload.success'),
      error: nullableString(event.error, 'acp-terminal-auth payload.error'),
    }
  }
  throw new Error(`unknown acp-terminal-auth event kind: ${String(kind)}`)
}

export function parseVoiceAssistStateEvent(value: unknown): VoiceAssistHudStateResponse {
  const event = exactObject(
    value,
    [
      'visible',
      'mode',
      'phase',
      'status_text',
      'partial_transcript',
      'final_transcript',
      'assistant_reply',
      'speaking',
      'peak',
      'conversation_id',
      'execution_mode',
      'target_window',
      'error',
      'pending_approval',
    ],
    'voice-assist-state payload',
  )
  let pending_approval: VoiceAssistHudStateResponse['pending_approval'] = null
  if (event.pending_approval !== null) {
    const p = exactObject(
      event.pending_approval,
      ['approval_id', 'tool_name', 'summary', 'target_label'],
      'voice-assist-state payload.pending_approval',
    )
    pending_approval = {
      approval_id: stringValue(p.approval_id, 'voice-assist-state payload.pending_approval.approval_id'),
      tool_name: stringValue(p.tool_name, 'voice-assist-state payload.pending_approval.tool_name'),
      summary: stringValue(p.summary, 'voice-assist-state payload.pending_approval.summary'),
      target_label: nullableString(p.target_label, 'voice-assist-state payload.pending_approval.target_label'),
    }
  }
  return {
    visible: booleanValue(event.visible, 'voice-assist-state payload.visible'),
    mode: enumValue(event.mode, ['idle', 'ptt', 'continuous'] as const, 'voice-assist-state payload.mode'),
    phase: stringValue(event.phase, 'voice-assist-state payload.phase'),
    status_text: stringValue(event.status_text, 'voice-assist-state payload.status_text'),
    partial_transcript: stringValue(event.partial_transcript, 'voice-assist-state payload.partial_transcript'),
    final_transcript: stringValue(event.final_transcript, 'voice-assist-state payload.final_transcript'),
    assistant_reply: stringValue(event.assistant_reply, 'voice-assist-state payload.assistant_reply'),
    speaking: booleanValue(event.speaking, 'voice-assist-state payload.speaking'),
    peak: nonnegativeFiniteNumber(event.peak, 'voice-assist-state payload.peak'),
    conversation_id: nullableString(event.conversation_id, 'voice-assist-state payload.conversation_id'),
    execution_mode: enumValue(
      event.execution_mode,
      ['background', 'foreground'] as const,
      'voice-assist-state payload.execution_mode',
    ),
    target_window: nullableString(event.target_window, 'voice-assist-state payload.target_window'),
    error: nullableString(event.error, 'voice-assist-state payload.error'),
    pending_approval,
  }
}

export function parseCreditsUpdatedEvent(value: unknown): CreditsUpdatedEvent {
  const event = exactObject(
    value,
    ['user_id', 'currency', 'sale_balance', 'transaction_id', 'updated_at'],
    'credits-updated payload',
  )
  return {
    user_id: stringValue(event.user_id, 'credits-updated payload.user_id'),
    currency: stringValue(event.currency, 'credits-updated payload.currency'),
    sale_balance: assertDecimal(event.sale_balance),
    transaction_id: nullableString(event.transaction_id, 'credits-updated payload.transaction_id'),
    updated_at: integerValue(event.updated_at, 'credits-updated payload.updated_at', 0),
  }
}

function parseVaultStateChangedEvent(value: unknown): VaultStateChangedEvent {
  const event = exactObject(value, ['state', 'lock_reason', 'recovery_reason'], 'vault-state-changed payload')
  const state = stringValue(event.state, 'vault-state-changed payload.state')
  if (state !== 'unlocked' && state !== 'locked' && state !== 'needs_recovery') {
    throw new Error(`vault-state-changed payload.state is unknown: ${state}`)
  }
  return {
    state,
    lock_reason: nullableString(event.lock_reason, 'vault-state-changed payload.lock_reason'),
    recovery_reason: nullableString(event.recovery_reason, 'vault-state-changed payload.recovery_reason'),
  }
}

/**
 * Validate every backend-owned event at the transport boundary. The exported
 * `listen` wrapper calls this for local Tauri and remote WebSocket delivery;
 * callers never receive a locally trusted shape and a remotely checked one.
 */
export function parseAppEventPayload<C extends AppEventChannel>(channel: C, value: unknown): AppEventPayloadMap[C]
export function parseAppEventPayload(channel: string, value: unknown): unknown
export function parseAppEventPayload(channel: string, value: unknown): unknown {
  switch (channel) {
    case 'chat-stream':
      return parseChatStreamEvent(value)
    case 'conversation-updated':
      return parseConversationUpdatedEvent(value)
    case 'queue-updated':
      return parseQueueUpdatedEvent(value)
    case 'board-updated':
      return parseBoardUpdatedEvent(value)
    case 'background-tasks-updated':
      return parseBackgroundTasksUpdatedEvent(value)
    case 'compact-start':
      return parseCompactStartEvent(value)
    case 'compact-done':
      return parseCompactDoneEvent(value)
    case 'user-command':
      return parseUserCommandEvent(value)
    case 'voice-model-download':
      return parseVoiceModelDownloadEvent(value)
    case 'voice-model-download-done':
      return parseVoiceModelDownloadDoneEvent(value)
    case 'voice-peak': {
      const event = exactObject(value, ['peak'], 'voice-peak payload')
      return { peak: nonnegativeFiniteNumber(event.peak, 'voice-peak payload.peak') }
    }
    case 'voice-assist-state':
      return parseVoiceAssistStateEvent(value)
    case 'insets-changed':
      return parseWindowInsetsEvent(value)
    case 'remote-resync':
      return parseRemoteResyncEvent(value)
    case 'plan-review-requested':
    case 'plan-review-updated':
      return parsePlanReviewEvent(value, channel)
    case 'media-generation-updated':
      return parseMediaGenerationUpdatedEvent(value)
    case 'acp-auth-required':
      return parseAcpAuthRequiredEvent(value)
    case 'acp-terminal-auth':
      return parseAcpTerminalAuthEvent(value)
    case 'credits-updated':
      return parseCreditsUpdatedEvent(value)
    case 'vault-state-changed':
      return parseVaultStateChangedEvent(value)
    default:
      throw new Error(`unknown app event channel: ${channel}`)
  }
}
