import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { api } from '@/api'
import i18n from '@/i18n'
import type { AssistantInfoResponse, McpToolInfoResponse } from '@/types'
import { AssistantSettings } from './assistant-settings'

vi.mock('@/api', () => ({
  api: {
    assistants: {
      list: vi.fn(),
      update: vi.fn(),
      create: vi.fn(),
      delete: vi.fn(),
    },
    providers: {
      list: vi.fn(),
      listModels: vi.fn(),
      getCapabilities: vi.fn(),
    },
    mcp: {
      listAllTools: vi.fn(),
    },
    skills: {
      list: vi.fn(),
      listBindings: vi.fn(),
    },
    preferences: {
      get: vi.fn(),
    },
    modelConfigs: {
      get: vi.fn(),
    },
    conversations: {
      getPrefixBoundThinkingImpact: vi.fn(),
      resetPrefixBoundThinking: vi.fn(),
    },
  },
}))

const mockApi = vi.mocked(api)

const ASSISTANT: AssistantInfoResponse = {
  id: 'assistant-1',
  name: 'Assistant One',
  description: null,
  avatar: null,
  system_prompt: 'You are helpful.',
  provider_id: null,
  model_id: null,
  temperature: null,
  top_p: null,
  max_tokens: null,
  is_default: true,
  sort_order: 0,
  created_at: 0,
  updated_at: 0,
  context_limit: 0,
  compact_keep_recent_tokens: 0,
  enabled_tools: null,
  thinking_enabled: false,
  thinking_budget: null,
  auto_compact_enabled: true,
  cache_ttl: null,
  cache_expiry_policy: 'compact',
  cache_max_warm_count: 3,
  cache_compact_min_tokens: 40_000,
  logical_model_id: null,
  deployment_id: null,
}

const TOOL: McpToolInfoResponse = {
  name: 'read_file',
  description: 'Read a file',
  source: 'builtin',
  server_name: null,
  admin_only: null,
  needs_approval: null,
  scope: null,
}

describe('AssistantSettings tool mode segment', () => {
  beforeAll(async () => {
    await i18n.changeLanguage('en')
  })

  beforeEach(() => {
    vi.clearAllMocks()
    mockApi.assistants.list.mockResolvedValue([ASSISTANT])
    mockApi.providers.list.mockResolvedValue([])
    mockApi.mcp.listAllTools.mockResolvedValue([TOOL])
    mockApi.skills.list.mockResolvedValue([])
    mockApi.skills.listBindings.mockResolvedValue([])
    mockApi.preferences.get.mockImplementation(async (request) => ({ key: request.key, value: null }) as never)
    mockApi.providers.listModels.mockResolvedValue([])
    mockApi.modelConfigs.get.mockResolvedValue(null)
    mockApi.providers.getCapabilities.mockRejectedValue(new Error('none'))
    mockApi.assistants.update.mockResolvedValue(ASSISTANT)
    mockApi.conversations.getPrefixBoundThinkingImpact.mockResolvedValue({ affected_conversations: 0 })
    mockApi.conversations.resetPrefixBoundThinking.mockResolvedValue({ cleared_messages: 0 })
  })

  it('switches all and custom modes and keeps custom tools in the save payload', async () => {
    const user = userEvent.setup()
    const { container } = render(<AssistantSettings />)

    await user.click(await screen.findByRole('button', { name: /Assistant One/ }))

    const segment = await waitFor(() => {
      const element = container.querySelector<HTMLElement>('[data-slot="segment"]')
      expect(element).not.toBeNull()
      return element as HTMLElement
    })
    const all = within(segment).getByRole('radio', { name: i18n.t('settings.assistant.toolsAll') })
    const custom = within(segment).getByRole('radio', { name: i18n.t('settings.assistant.toolsCustom') })

    expect(all).toHaveAttribute('aria-checked', 'true')

    await user.click(custom)
    expect(custom).toHaveAttribute('aria-checked', 'true')
    expect(container.querySelector('[data-slot="tool-list"]')).toBeInTheDocument()
    await user.click(screen.getByRole('checkbox', { name: TOOL.name }))
    await user.click(screen.getByRole('button', { name: i18n.t('common.save') }))

    await waitFor(() =>
      expect(mockApi.assistants.update).toHaveBeenCalledWith(
        expect.objectContaining({
          id: ASSISTANT.id,
          enabled_tools: [TOOL.name],
        }),
      ),
    )
  })

  it('warns before saving a system prompt change when Anthropic thinking conversations are affected and cancels by default', async () => {
    mockApi.conversations.getPrefixBoundThinkingImpact.mockResolvedValue({ affected_conversations: 2 })
    mockApi.conversations.resetPrefixBoundThinking.mockResolvedValue({ cleared_messages: 4 })
    const user = userEvent.setup()
    render(<AssistantSettings />)

    await user.click(await screen.findByRole('button', { name: /Assistant One/ }))
    const promptInput = await screen.findByRole('textbox', { name: i18n.t('settings.assistant.systemPrompt') })
    await user.type(promptInput, ' Extra rule.')
    await user.click(screen.getByRole('button', { name: i18n.t('common.save') }))

    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent(i18n.t('settings.thinkingPrefixWarning.title'))
    expect(dialog).toHaveTextContent('2')

    // Default choice: cancel keeps the configuration unchanged.
    await user.click(within(dialog).getByRole('button', { name: i18n.t('settings.thinkingPrefixWarning.cancel') }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(mockApi.assistants.update).not.toHaveBeenCalled()
    expect(mockApi.conversations.resetPrefixBoundThinking).not.toHaveBeenCalled()

    // Explicit confirmation saves and resets invalidated thinking blocks.
    await user.click(screen.getByRole('button', { name: i18n.t('common.save') }))
    const secondDialog = await screen.findByRole('alertdialog')
    await user.click(
      within(secondDialog).getByRole('button', { name: i18n.t('settings.thinkingPrefixWarning.confirm') }),
    )

    await waitFor(() =>
      expect(mockApi.assistants.update).toHaveBeenCalledWith(
        expect.objectContaining({
          id: ASSISTANT.id,
          system_prompt: 'You are helpful. Extra rule.',
        }),
      ),
    )
    expect(mockApi.conversations.resetPrefixBoundThinking).toHaveBeenCalledWith({
      assistant_id: ASSISTANT.id,
      provider_id: null,
      model_id: null,
    })
  })
})

describe('AssistantSettings model lock', () => {
  const bound: AssistantInfoResponse = {
    ...ASSISTANT,
    provider_id: 'p1',
    model_id: 'm1',
    thinking_enabled: true,
  }

  beforeAll(async () => {
    await i18n.changeLanguage('en')
  })

  beforeEach(() => {
    vi.clearAllMocks()
    mockApi.assistants.list.mockResolvedValue([bound])
    mockApi.providers.list.mockResolvedValue([{ id: 'p1', name: 'Gemma' } as never])
    mockApi.mcp.listAllTools.mockResolvedValue([TOOL])
    mockApi.skills.list.mockResolvedValue([])
    mockApi.skills.listBindings.mockResolvedValue([])
    mockApi.preferences.get.mockImplementation(async (request) => ({ key: request.key, value: null }) as never)
    mockApi.providers.listModels.mockResolvedValue([{ id: 'm1', name: 'm1' }])
    mockApi.modelConfigs.get.mockResolvedValue({
      profile: { context_window: 128000 },
    } as never)
    mockApi.providers.getCapabilities.mockResolvedValue({
      supports_thinking: true,
      max_context_tokens: 128000,
      supported_cache_ttls: ['5m', '1h'],
      default_cache_ttl: '5m',
      default_cache_ttl_secs: null,
      image_token_estimate: null,
      file_token_estimate: null,
    } as never)
    mockApi.conversations.getPrefixBoundThinkingImpact.mockResolvedValue({ affected_conversations: 0 })
    mockApi.conversations.resetPrefixBoundThinking.mockResolvedValue({ cleared_messages: 0 })
    mockApi.assistants.update.mockResolvedValue(bound)
  })

  async function openEditor(user: ReturnType<typeof userEvent.setup>) {
    render(<AssistantSettings />)
    await user.click(await screen.findByRole('button', { name: /Assistant One/ }))
    expect(
      await screen.findByText(i18n.t('settings.assistant.contextLimitCap', { window: 128000 })),
    ).toBeInTheDocument()
  }

  it('refuses a context limit above the bound model window', async () => {
    const user = userEvent.setup()
    await openEditor(user)

    const field = screen.getByRole('textbox', { name: i18n.t('settings.assistant.contextLimit') })
    await user.clear(field)
    await user.type(field, '1000000')
    await user.click(screen.getByRole('button', { name: i18n.t('common.save') }))

    const alerts = await screen.findAllByRole('alert')
    expect(
      alerts.some((el) =>
        el.textContent?.includes(i18n.t('settings.assistant.contextLimitExceedsModel', { window: 128000 })),
      ),
    ).toBe(true)
    expect(mockApi.assistants.update).not.toHaveBeenCalled()
  })

  it('saves a context limit inside the bound model window', async () => {
    const user = userEvent.setup()
    await openEditor(user)

    const field = screen.getByRole('textbox', { name: i18n.t('settings.assistant.contextLimit') })
    await user.clear(field)
    await user.type(field, '64000')
    await user.click(screen.getByRole('button', { name: i18n.t('common.save') }))

    await waitFor(() =>
      expect(mockApi.assistants.update).toHaveBeenCalledWith(
        expect.objectContaining({ id: bound.id, context_limit: 64000 }),
      ),
    )
  })

  it('refuses thinking when the bound model cannot think', async () => {
    mockApi.providers.getCapabilities.mockResolvedValue({
      supports_thinking: false,
      max_context_tokens: 128000,
      supported_cache_ttls: [],
      default_cache_ttl: null,
      default_cache_ttl_secs: null,
      image_token_estimate: null,
      file_token_estimate: null,
    } as never)
    const user = userEvent.setup()
    await openEditor(user)

    expect(await screen.findByText(i18n.t('settings.assistant.thinkingUnsupported'))).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: i18n.t('common.save') }))
    expect(mockApi.assistants.update).not.toHaveBeenCalled()
  })

  // A local model's capability read fails whenever its file does; the window
  // lives on the stored profile and must survive that failure, or the lock is
  // missing exactly where the 1M override used to reach the GPU runtime.
  it('still caps the context limit when the capability read fails', async () => {
    mockApi.providers.getCapabilities.mockRejectedValue(new Error('local file unavailable'))
    const user = userEvent.setup()
    await openEditor(user)

    const field = screen.getByRole('textbox', { name: i18n.t('settings.assistant.contextLimit') })
    await user.clear(field)
    await user.type(field, '1000000')
    await user.click(screen.getByRole('button', { name: i18n.t('common.save') }))

    const alerts = await screen.findAllByRole('alert')
    expect(alerts.some((el) => el.textContent?.includes('local file unavailable'))).toBe(true)
    expect(
      alerts.some((el) =>
        el.textContent?.includes(i18n.t('settings.assistant.contextLimitExceedsModel', { window: 128000 })),
      ),
    ).toBe(true)
    expect(mockApi.assistants.update).not.toHaveBeenCalled()
  })
})
