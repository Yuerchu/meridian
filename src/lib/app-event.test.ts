import { describe, expect, it } from 'vitest'

import {
  parseAppEventPayload,
  parseCompactDoneEvent,
  parseCompactStartEvent,
  parseConversationUpdatedEvent,
  parseQueueUpdatedEvent,
  parsePlanReviewEvent,
  parseRemoteResyncEvent,
  parseUserCommandEvent,
  parseVoiceModelDownloadDoneEvent,
  parseVoiceModelDownloadEvent,
  parseWindowInsetsEvent,
} from './app-event'

const commandResult = {
  conversation_id: 'conversation-1',
  turn_id: 'turn-1',
  message_id: 'message-1',
  status: 'completed',
  stdout: 'done',
  stderr: '',
  exit_code: 0,
  timed_out: false,
  truncated: false,
  sandbox: 'host',
  duration_ms: 5,
  cwd: 'C:/repo',
  host: 'desktop',
  error: null,
  can_retry_without_sandbox: false,
  retry_without_sandbox: false,
}

describe('closed first-party event contracts', () => {
  it('accepts the exact conversation and queue shapes', () => {
    expect(parseConversationUpdatedEvent({ conversation_id: 'conversation-1' })).toEqual({
      conversation_id: 'conversation-1',
    })
    expect(parseQueueUpdatedEvent({ conversation_id: 'conversation-1', delivered: false })).toEqual({
      conversation_id: 'conversation-1',
      delivered: false,
    })
  })

  it('rejects old names, missing queue flags, and extra fields', () => {
    expect(() => parseConversationUpdatedEvent({ id: 'conversation-1' })).toThrow('must contain exactly')
    expect(() => parseQueueUpdatedEvent({ conversation_id: 'conversation-1' })).toThrow('must contain exactly')
    expect(() => parseQueueUpdatedEvent({ conversation_id: 'conversation-1', delivered: false, future: true })).toThrow(
      'must contain exactly',
    )
  })

  it('requires one complete compact-start and compact-done shape', () => {
    expect(parseCompactStartEvent({ conversation_id: 'conversation-1', mid_turn: true, trigger: 'threshold' })).toEqual(
      { conversation_id: 'conversation-1', mid_turn: true, trigger: 'threshold' },
    )
    expect(
      parseCompactDoneEvent({
        conversation_id: 'conversation-1',
        mid_turn: true,
        trigger: 'threshold',
        outcome: 'completed',
        tokens_reclaimed: 42,
        error: null,
      }),
    ).toMatchObject({ outcome: 'completed', tokens_reclaimed: 42, error: null })
  })

  it('rejects missing, extra, unknown, and inconsistent compaction values', () => {
    expect(() =>
      parseCompactStartEvent({ conversation_id: 'conversation-1', mid_turn: true, trigger: 'future' }),
    ).toThrow('trigger must be one of')
    expect(() =>
      parseCompactDoneEvent({
        conversation_id: 'conversation-1',
        mid_turn: true,
        trigger: 'threshold',
        outcome: 'completed',
        error: null,
      }),
    ).toThrow('must contain exactly')
    expect(() =>
      parseCompactDoneEvent({
        conversation_id: 'conversation-1',
        mid_turn: true,
        trigger: 'threshold',
        outcome: 'completed',
        tokens_reclaimed: null,
        error: 'not allowed',
      }),
    ).toThrow('must be null')
    expect(() =>
      parseCompactDoneEvent({
        conversation_id: 'conversation-1',
        mid_turn: true,
        trigger: 'threshold',
        outcome: 'failed',
        tokens_reclaimed: null,
        error: null,
        future: true,
      }),
    ).toThrow('must contain exactly')
  })

  it('parses both tagged user-command variants and rejects incomplete results', () => {
    expect(
      parseUserCommandEvent({
        type: 'start',
        conversation_id: 'conversation-1',
        turn_id: 'turn-1',
        message_id: 'message-1',
        cwd: 'C:/repo',
        host: 'desktop',
        retry_without_sandbox: false,
      }),
    ).toMatchObject({ type: 'start', conversation_id: 'conversation-1' })
    expect(parseUserCommandEvent({ type: 'finish', result: commandResult })).toEqual({
      type: 'finish',
      result: commandResult,
    })

    const { error: _error, ...missingError } = commandResult
    expect(() => parseUserCommandEvent({ type: 'finish', result: missingError })).toThrow('must contain exactly')
    expect(() => parseUserCommandEvent({ type: 'future' })).toThrow('type must be one of')
    expect(() =>
      parseUserCommandEvent({
        type: 'start',
        conversation_id: 'conversation-1',
        turn_id: 'turn-1',
        message_id: 'message-1',
        cwd: 'C:/repo',
        host: 'desktop',
        retry_without_sandbox: false,
        future: true,
      }),
    ).toThrow('must contain exactly')
  })

  it('uses tagged, exact voice progress and terminal variants', () => {
    expect(parseVoiceModelDownloadEvent({ type: 'progress', downloaded: 10, total: null })).toEqual({
      type: 'progress',
      downloaded: 10,
      total: null,
    })
    expect(parseVoiceModelDownloadDoneEvent({ type: 'completed' })).toEqual({ type: 'completed' })
    expect(parseVoiceModelDownloadDoneEvent({ type: 'cancelled' })).toEqual({ type: 'cancelled' })
    expect(parseVoiceModelDownloadDoneEvent({ type: 'failed', error: 'network' })).toEqual({
      type: 'failed',
      error: 'network',
    })

    expect(() => parseVoiceModelDownloadEvent({ downloaded: 10, total: null })).toThrow('must contain exactly')
    expect(() => parseVoiceModelDownloadEvent({ type: 'future', downloaded: 10, total: null })).toThrow(
      'type must be one of',
    )
    expect(() => parseVoiceModelDownloadDoneEvent({ type: 'completed', error: 'ignored before' })).toThrow(
      'must contain exactly',
    )
  })

  it('validates device-local insets and resync payloads exactly', () => {
    const insets = { top: 1.5, right: 0, bottom: 24, left: 0, ime_bottom: 320.25 }
    expect(parseWindowInsetsEvent(insets)).toEqual(insets)
    expect(() => parseWindowInsetsEvent({ ...insets, future: true })).toThrow('must contain exactly')
    expect(() => parseWindowInsetsEvent({ top: 1.5, right: 0, bottom: 24, left: 0, imeBottom: 320.25 })).toThrow(
      'must contain exactly',
    )
    expect(() => parseWindowInsetsEvent({ ...insets, ime_bottom: -1 })).toThrow('finite number')
    expect(parseRemoteResyncEvent({})).toEqual({})
    expect(() => parseRemoteResyncEvent({ replayed: false })).toThrow('must contain exactly')
  })

  it('keeps plan-review events as exact invalidations', () => {
    const event = {
      review_id: 'review-1',
      conversation_id: 'conversation-1',
      document_id: 'document-1',
      revision_id: 'revision-1',
      turn_id: 'turn-1',
      status: 'pending',
      lock_version: 0,
    }
    expect(parsePlanReviewEvent(event)).toEqual(event)
    expect(parseAppEventPayload('plan-review-updated', { ...event, status: 'approved' })).toMatchObject({
      review_id: 'review-1',
      status: 'approved',
    })
    expect(() => parsePlanReviewEvent({ ...event, delivery_state: 'queued' })).toThrow('must contain exactly')
    expect(() => parsePlanReviewEvent({ ...event, status: 'future' })).toThrow('status must be one of')
  })

  it('dispatches the same exact parser from the transport boundary', () => {
    expect(parseAppEventPayload('queue-updated', { conversation_id: 'conversation-1', delivered: true })).toEqual({
      conversation_id: 'conversation-1',
      delivered: true,
    })
    expect(() => parseAppEventPayload('queue-updated', { conversation_id: 'conversation-1' })).toThrow(
      'must contain exactly',
    )
    expect(() => parseAppEventPayload('future-channel', {})).toThrow('unknown app event channel')
  })

  it('validates acp-auth-required and acp-terminal-auth events strictly', () => {
    const authRequired = {
      agent_id: 'antigravity',
      agent_name: 'Antigravity',
      conversation_id: 'conv-1',
      methods: [
        {
          id: 'terminal-login',
          name: 'Log in with Google',
          description: null,
          method_type: 'terminal',
          args: ['--login'],
          env: {},
          sensitive_env_keys: [],
        },
      ],
      supports_logout: true,
      supports_terminal_auth: true,
    }
    expect(parseAppEventPayload('acp-auth-required', authRequired)).toEqual(authRequired)
    expect(() => parseAppEventPayload('acp-auth-required', { ...authRequired, extra: true })).toThrow(
      'must contain exactly',
    )

    expect(
      parseAppEventPayload('acp-terminal-auth', {
        kind: 'output',
        auth_session_id: 'auth-1',
        data: 'Open browser...',
      }),
    ).toEqual({ kind: 'output', auth_session_id: 'auth-1', data: 'Open browser...' })

    expect(
      parseAppEventPayload('acp-terminal-auth', {
        kind: 'exited',
        auth_session_id: 'auth-1',
        exit_code: 0,
        success: true,
        error: null,
      }),
    ).toEqual({ kind: 'exited', auth_session_id: 'auth-1', exit_code: 0, success: true, error: null })
  })

  it('validates credits-updated events strictly with canonical DecimalString balance', () => {
    const valid = {
      user_id: 'u_1',
      currency: 'USD',
      sale_balance: '42.5',
      transaction_id: null,
      updated_at: 1_700_000_000_000,
    }
    expect(parseAppEventPayload('credits-updated', valid)).toEqual(valid)

    expect(() =>
      parseAppEventPayload('credits-updated', {
        ...valid,
        sale_balance: 42.5,
      }),
    ).toThrow('Decimal wire value must be a string')

    expect(() =>
      parseAppEventPayload('credits-updated', {
        ...valid,
        sale_balance: '42.50',
      }),
    ).toThrow('Decimal wire value is not canonical')

    expect(() =>
      parseAppEventPayload('credits-updated', {
        user_id: 'u_1',
        currency: 'USD',
        sale_balance: '42.5',
        updated_at: 1_700_000_000_000,
      }),
    ).toThrow('must contain exactly')

    expect(() =>
      parseAppEventPayload('credits-updated', {
        ...valid,
        cost_balance: '10',
      }),
    ).toThrow('must contain exactly')
  })
})
