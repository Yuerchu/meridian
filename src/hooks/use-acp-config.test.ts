import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, expect, test, vi } from 'vitest'

import { api } from '@/api'
import { parseChatStreamEvent } from '@/lib/chat-stream-event'
import { useAcpConfig } from './use-acp-config'

let streamListener: ((event: { payload: unknown }) => void) | null = null

vi.mock('@/api', () => ({ api: { acp: { getSessionConfig: vi.fn(), setSessionConfig: vi.fn() } } }))
vi.mock('@/lib/transport', () => ({
  listen: (channel: string, handler: (event: { payload: unknown }) => void) => {
    if (channel === 'chat-stream') streamListener = handler
    return Promise.resolve(() => {
      if (streamListener === handler) streamListener = null
    })
  },
}))

beforeEach(() => {
  vi.clearAllMocks()
  streamListener = null
})

// The picker's refusal was `.catch(() => {})`: the model did not change and
// nothing said why.
test('a refused change keeps the agent’s reason', async () => {
  vi.mocked(api.acp.getSessionConfig).mockResolvedValue([])
  vi.mocked(api.acp.setSessionConfig).mockRejectedValueOnce('model not available on this plan')
  const { result } = renderHook(() => useAcpConfig('c1', true))
  await waitFor(() => expect(api.acp.getSessionConfig).toHaveBeenCalled())

  await act(async () => {
    await result.current.set('model', 'opus').catch(() => undefined)
  })

  expect(result.current.error).toBe('model not available on this plan')
  act(() => result.current.dismissError())
  expect(result.current.error).toBeNull()
})

test('a failed read of the knobs is an error, not an agent with none', async () => {
  vi.mocked(api.acp.getSessionConfig).mockRejectedValueOnce('response failed validation')
  const { result } = renderHook(() => useAcpConfig('c1', true))
  await waitFor(() => expect(result.current.error).toBe('response failed validation'))
})

test('a pushed acp_config event populates current_value in snake_case without needing a manual set', async () => {
  vi.mocked(api.acp.getSessionConfig).mockResolvedValue([])
  const { result } = renderHook(() => useAcpConfig('c1', true))
  await waitFor(() => expect(streamListener).not.toBeNull())

  const parsed = parseChatStreamEvent({
    type: 'acp_config',
    conversation_id: 'c1',
    config_options: [
      {
        id: 'model',
        name: 'Model',
        description: null,
        category: 'model',
        type: 'select',
        current_value: 'gemini-4-neon',
        options: [{ value: 'gemini-4-neon', name: 'Gemini 4 Neon', description: null }],
      },
      {
        id: 'thought_level',
        name: 'Thinking Level',
        description: null,
        category: 'thought_level',
        type: 'select',
        current_value: 'high',
        options: [{ value: 'high', name: 'High', description: null }],
      },
    ],
  })

  act(() => {
    streamListener?.({ payload: parsed })
  })

  expect(result.current.options).toHaveLength(2)
  expect(result.current.options[0].current_value).toBe('gemini-4-neon')
  expect(result.current.options[1].current_value).toBe('high')
})
