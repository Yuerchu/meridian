import { beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '@/i18n'
import {
  commitPrefixBoundThinkingReset,
  confirmPrefixBoundThinkingChange,
  GLOBAL_THINKING_PREFIX_SCOPE,
} from './thinking-prefix-guard'

const mockGetImpact = vi.fn()
const mockReset = vi.fn()

vi.mock('@/api', () => ({
  api: {
    conversations: {
      getPrefixBoundThinkingImpact: (...args: unknown[]) => mockGetImpact(...args),
      resetPrefixBoundThinking: (...args: unknown[]) => mockReset(...args),
    },
  },
}))

describe('thinking-prefix-guard', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('proceeds without warning when no active conversations carry Anthropic thinking blocks', async () => {
    mockGetImpact.mockResolvedValue({ affected_conversations: 0 })
    const confirm = vi.fn()

    const result = await confirmPrefixBoundThinkingChange(GLOBAL_THINKING_PREFIX_SCOPE, confirm, i18n.t)

    expect(result).toEqual({ proceed: true, affectedConversations: 0 })
    expect(confirm).not.toHaveBeenCalled()
    await commitPrefixBoundThinkingReset(GLOBAL_THINKING_PREFIX_SCOPE, result.affectedConversations)
    expect(mockReset).not.toHaveBeenCalled()
  })

  it('warns the user and aborts by default when cancelled', async () => {
    mockGetImpact.mockResolvedValue({ affected_conversations: 3 })
    const confirm = vi.fn().mockResolvedValue(false)
    const scope = { assistant_id: 'a1', provider_id: null, model_id: null }

    const result = await confirmPrefixBoundThinkingChange(scope, confirm, i18n.t)

    expect(result).toEqual({ proceed: false, affectedConversations: 3 })
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        heading: i18n.t('settings.thinkingPrefixWarning.title'),
        description: i18n.t('settings.thinkingPrefixWarning.body', { count: 3 }),
        confirmLabel: i18n.t('settings.thinkingPrefixWarning.confirm'),
        cancelLabel: i18n.t('settings.thinkingPrefixWarning.cancel'),
        tone: 'danger',
      }),
    )
    expect(mockReset).not.toHaveBeenCalled()
  })

  it('resets invalidated thinking blocks only after explicit confirmation', async () => {
    mockGetImpact.mockResolvedValue({ affected_conversations: 2 })
    mockReset.mockResolvedValue({ cleared_messages: 5 })
    const confirm = vi.fn().mockResolvedValue(true)
    const scope = { assistant_id: null, provider_id: 'p1', model_id: 'claude-opus-5-5' }

    const result = await confirmPrefixBoundThinkingChange(scope, confirm, i18n.t)
    expect(result).toEqual({ proceed: true, affectedConversations: 2 })

    await commitPrefixBoundThinkingReset(scope, result.affectedConversations)
    expect(mockReset).toHaveBeenCalledWith(scope)
  })
})
