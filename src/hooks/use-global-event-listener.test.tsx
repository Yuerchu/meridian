import { act, renderHook, waitFor } from '@testing-library/react'

import i18n from '@/i18n'
import { usePlanReviewStore } from '@/stores/plan-review-store'
import type { UserCommandEvent, UserCommandResultResponse } from '@/types'
import { isPermissionGranted, sendNotification } from '@tauri-apps/plugin-notification'

const mocks = vi.hoisted(() => {
  const listeners = new Map<string, (event: { payload: unknown }) => void>()
  return {
    listeners,
    unlisten: vi.fn(),
    store: {
      beginShellCommand: vi.fn(),
      finishShellCommand: vi.fn(),
      loadMessages: vi.fn(() => Promise.resolve()),
      loadAllPending: vi.fn(),
      handlePlanReviewEvent: vi.fn(),
      handleToolApproval: vi.fn(),
      handleStop: vi.fn(),
      setBackgroundRunning: vi.fn(),
      activeId: null,
      conversations: [{ id: 'conversation-1', title: 'Plan conversation' }],
      sessions: {},
    },
    runningCounts: vi.fn(() => Promise.resolve([{ conversation_id: 'conversation-1', running: 1 }])),
    getPlatform: vi.fn(() => Promise.resolve('windows' as const)),
  }
})

vi.mock('@/api', () => ({
  api: {
    backgroundTasks: { listCounts: mocks.runningCounts },
    platform: { getInfo: mocks.getPlatform },
  },
}))

vi.mock('@/lib/transport', () => ({
  listen: vi.fn((name: string, handler: (event: { payload: unknown }) => void) => {
    mocks.listeners.set(name, handler)
    return Promise.resolve(mocks.unlisten)
  }),
}))

vi.mock('@/stores/conversation-store', () => ({
  useConversationStore: { getState: () => mocks.store },
}))

vi.mock('@tauri-apps/plugin-notification', () => ({
  isPermissionGranted: vi.fn(() => Promise.resolve(false)),
  requestPermission: vi.fn(() => Promise.resolve('denied')),
  sendNotification: vi.fn(),
}))

import { useGlobalEventListener } from './use-global-event-listener'

const result: UserCommandResultResponse = {
  conversation_id: 'conversation-1',
  turn_id: 'turn-1',
  message_id: 'message-1',
  status: 'completed',
  stdout: 'done',
  stderr: '',
  exit_code: 0,
  timed_out: false,
  truncated: false,
  sandbox: 'windows_restricted_token',
  duration_ms: 5,
  cwd: 'C:/repo',
  host: 'desktop',
  error: null,
  can_retry_without_sandbox: false,
  retry_without_sandbox: false,
}

describe('global user-command events', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.listeners.clear()
    usePlanReviewStore.setState({ activeReviewId: null, summaries: {} })
  })

  it('tracks start and finish outside the mounted ChatView and reloads the transcript', () => {
    renderHook(() => useGlobalEventListener())
    const listener = mocks.listeners.get('user-command')
    expect(listener).toBeDefined()

    const start: UserCommandEvent = {
      type: 'start',
      conversation_id: 'conversation-1',
      turn_id: 'turn-1',
      message_id: 'message-1',
      cwd: 'C:/repo',
      host: 'desktop',
      retry_without_sandbox: false,
    }
    act(() => listener?.({ payload: start }))
    expect(mocks.store.beginShellCommand).toHaveBeenCalledWith('conversation-1', 'turn-1')
    expect(mocks.store.loadMessages).toHaveBeenCalledWith('conversation-1')

    act(() => listener?.({ payload: { type: 'finish', result } satisfies UserCommandEvent }))
    expect(mocks.store.finishShellCommand).toHaveBeenCalledWith(result)
    expect(mocks.store.loadMessages).toHaveBeenLastCalledWith('conversation-1')
    expect(mocks.store.loadMessages).toHaveBeenCalledTimes(2)
  })

  it('parses chat-stream payloads before dispatching them to the store', () => {
    renderHook(() => useGlobalEventListener())
    const listener = mocks.listeners.get('chat-stream')
    expect(listener).toBeDefined()

    expect(() =>
      listener?.({
        payload: {
          type: 'tool_result',
          call_id: 'call-1',
          result: 'done',
          outcome: 'future',
          media: [],
          message_id: 'message-1',
          conversation_id: 'conversation-1',
        },
      }),
    ).toThrow('tool_result event.outcome must be one of')
  })

  // The sidebar reads every conversation's running commands on mount and
  // again whenever any task moves.
  it('keeps the running background commands current', async () => {
    mocks.runningCounts.mockClear()
    mocks.store.setBackgroundRunning.mockClear()
    renderHook(() => useGlobalEventListener())
    await waitFor(() => expect(mocks.store.setBackgroundRunning).toHaveBeenCalledTimes(1))
    act(() => mocks.listeners.get('background-tasks-updated')?.({ payload: { conversation_id: 'conversation-1' } }))
    await waitFor(() => expect(mocks.store.setBackgroundRunning).toHaveBeenCalledTimes(2))
    expect(mocks.store.setBackgroundRunning).toHaveBeenLastCalledWith([
      { conversation_id: 'conversation-1', running: 1 },
    ])
  })

  // Nobody was waiting on a turn a background task woke, so it is said however
  // short it was; an ordinary short turn is not.
  it('tells somebody elsewhere that a turn nobody asked for has ended', async () => {
    vi.mocked(isPermissionGranted).mockResolvedValue(true)
    vi.mocked(sendNotification).mockClear()
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    mocks.store.sessions = {
      'conversation-1': { liveTriggers: { woken: 'task_completion', asked: 'user' } },
    } as typeof mocks.store.sessions
    renderHook(() => useGlobalEventListener())
    const listener = mocks.listeners.get('chat-stream')
    for (const turn_id of ['asked', 'woken']) {
      act(() =>
        listener?.({
          payload: {
            type: 'stop',
            reason: 'end_turn',
            message_id: 'message-1',
            turn_id,
            conversation_id: 'conversation-1',
            input_tokens: null,
            output_tokens: null,
          },
        }),
      )
    }
    await waitFor(() => expect(sendNotification).toHaveBeenCalledTimes(1))
    expect(vi.mocked(sendNotification).mock.calls[0][0].body).toBe(
      'A background command finished, and the assistant followed up',
    )
    mocks.store.sessions = {}
    focus.mockRestore()
  })

  it('calls a question a question in the OS notification, under either name', async () => {
    vi.mocked(isPermissionGranted).mockResolvedValue(true)
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    renderHook(() => useGlobalEventListener())
    const listener = mocks.listeners.get('chat-stream')
    for (const [index, tool_name] of ['ask_user', 'AskUserQuestion', 'run_command'].entries()) {
      act(() =>
        listener?.({
          payload: {
            type: 'tool_approval_req',
            approval_id: `approval-${index}`,
            call_id: `call-${index}`,
            tool_name,
            arguments: '{}',
            message_id: 'message-1',
            conversation_id: 'conversation-1',
            delegation: null,
            retry: null,
            acp_escalation: null,
            asked_at: 1_700_000_000_000,
          },
        }),
      )
    }
    await waitFor(() => expect(sendNotification).toHaveBeenCalledTimes(3))
    expect(vi.mocked(sendNotification).mock.calls.map(([n]) => n.body)).toEqual([
      'Action required: Question',
      'Action required: Question',
      'Action required: run_command',
    ])
    focus.mockRestore()
  })

  it('tracks settled plan review updates without firing delivery attention alerts', async () => {
    vi.mocked(isPermissionGranted).mockResolvedValue(true)
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    renderHook(() => useGlobalEventListener())
    const listener = mocks.listeners.get('plan-review-updated')
    const approved = {
      review_id: 'review-1',
      conversation_id: 'conversation-1',
      document_id: 'document-1',
      revision_id: 'revision-1',
      turn_id: 'turn-1',
      status: 'approved',
      lock_version: 1,
    } as const

    act(() => listener?.({ payload: approved }))
    expect(sendNotification).not.toHaveBeenCalled()
    focus.mockRestore()
  })

  it('suppresses duplicate Tauri approval notifications on Android where native Live Updates own them', async () => {
    vi.resetModules()
    mocks.getPlatform.mockResolvedValueOnce('android')
    vi.mocked(isPermissionGranted).mockResolvedValue(true)
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    const { useGlobalEventListener: freshHook } = await import('./use-global-event-listener')
    renderHook(() => freshHook())
    await waitFor(() => expect(mocks.getPlatform).toHaveBeenCalled())
    const listener = mocks.listeners.get('chat-stream')
    act(() =>
      listener?.({
        payload: {
          type: 'tool_approval_req',
          approval_id: 'approval-android-1',
          call_id: 'call-android-1',
          tool_name: 'ask_user',
          arguments: '{}',
          message_id: 'message-1',
          conversation_id: 'conversation-1',
          delegation: null,
          retry: null,
          acp_escalation: null,
          asked_at: 1_700_000_000_000,
        },
      }),
    )
    expect(sendNotification).not.toHaveBeenCalled()
    focus.mockRestore()
  })
})
