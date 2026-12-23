import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { api } from '@/api'
import i18n from '@/i18n'
import { useConversationStore } from '@/stores/conversation-store'
import type { BoardReviewConfigInfoResponse, ProviderInfoResponse, ProviderModelInfoResponse } from '@/types'
import { BoardReviewSettings } from './board-review-settings'

const PROVIDERS: ProviderInfoResponse[] = [
  {
    id: 'prov-openai',
    name: 'OpenAI',
    provider_type: 'openai',
    api_base: 'https://api.openai.com/v1',
    api_format: null,
    icon: null,
    enabled: true,
    has_api_key: true,
    auth_mode: 'api_key',
    credential_kind: 'api_key',
    local_backend: null,
    created_at: 1,
    updated_at: 1,
  },
]

const MODELS: ProviderModelInfoResponse[] = [{ id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra', owned_by: null }]

function configResponse(overrides: Partial<BoardReviewConfigInfoResponse> = {}): BoardReviewConfigInfoResponse {
  return {
    project_id: null,
    has_override: false,
    own: null,
    pair: { agent_kind: 'native', acp_agent_id: null, provider_id: null, model: null },
    final_gate: { agent_kind: 'native', acp_agent_id: null, provider_id: null, model: null },
    lark_notify_enabled: false,
    lark_notify_receive_id: null,
    lark_notify_after_secs: 180,
    ...overrides,
  }
}

beforeEach(async () => {
  await i18n.changeLanguage('en')
  useConversationStore.setState({ projects: [] })
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('BoardReviewSettings', () => {
  it('picks provider and model as a pair and saves both ids', async () => {
    const user = userEvent.setup()
    vi.spyOn(api.acp, 'listAgents').mockResolvedValue([])
    vi.spyOn(api.providers, 'list').mockResolvedValue(PROVIDERS)
    vi.spyOn(api.providers, 'listModels').mockResolvedValue(MODELS)
    vi.spyOn(api.board, 'getReviewConfig').mockResolvedValue(configResponse())
    const setReviewConfig = vi.spyOn(api.board, 'setReviewConfig').mockResolvedValue(
      configResponse({
        pair: {
          agent_kind: 'native',
          acp_agent_id: null,
          provider_id: 'prov-openai',
          model: 'gpt-6.3-astra',
        },
      }),
    )

    render(<BoardReviewSettings onClose={vi.fn()} onError={vi.fn()} />)

    const saveBtn = await screen.findByRole('button', { name: i18n.t('board.review.save') })
    await waitFor(() => expect(saveBtn).toBeEnabled())

    const providerSelects = screen.getAllByRole('button', { name: new RegExp(i18n.t('settings.assistant.provider')) })
    await user.click(providerSelects[0])
    await user.click(await screen.findByRole('option', { name: 'OpenAI' }))

    // Half-pair (provider chosen, model not chosen yet) shows warning and disables Save.
    expect(await screen.findByText(i18n.t('board.review.incompleteModelPair'))).toBeInTheDocument()
    expect(saveBtn).toBeDisabled()

    const modelSelects = await screen.findAllByRole('button', {
      name: new RegExp(i18n.t('settings.assistant.model')),
    })
    await user.click(modelSelects[0])
    await user.click(await screen.findByRole('option', { name: 'GPT-6.3 Astra' }))

    await waitFor(() => expect(saveBtn).toBeEnabled())
    await user.click(saveBtn)

    await waitFor(() => expect(setReviewConfig).toHaveBeenCalledTimes(1))
    expect(setReviewConfig).toHaveBeenCalledWith(
      expect.objectContaining({
        pair_agent_kind: 'native',
        pair_provider_id: 'prov-openai',
        pair_model: 'gpt-6.3-astra',
        final_agent_kind: 'native',
        final_provider_id: null,
        final_model: null,
      }),
    )
  })

  it('flags legacy bare-model config and lets the user clear it to save', async () => {
    const user = userEvent.setup()
    vi.spyOn(api.acp, 'listAgents').mockResolvedValue([])
    vi.spyOn(api.providers, 'list').mockResolvedValue(PROVIDERS)
    vi.spyOn(api.board, 'getReviewConfig').mockResolvedValue(
      configResponse({
        pair: { agent_kind: 'native', acp_agent_id: null, provider_id: null, model: 'gpt-6.3-astra' },
      }),
    )
    const setReviewConfig = vi.spyOn(api.board, 'setReviewConfig').mockResolvedValue(configResponse())

    render(<BoardReviewSettings onClose={vi.fn()} onError={vi.fn()} />)

    expect(await screen.findByText(i18n.t('board.review.incompleteModelPair'))).toBeInTheDocument()
    const saveBtn = screen.getByRole('button', { name: i18n.t('board.review.save') })
    expect(saveBtn).toBeDisabled()

    await user.click(screen.getByRole('button', { name: i18n.t('board.review.clearModelOverride') }))
    await waitFor(() => expect(saveBtn).toBeEnabled())
    await user.click(saveBtn)

    await waitFor(() => expect(setReviewConfig).toHaveBeenCalledTimes(1))
    expect(setReviewConfig).toHaveBeenCalledWith(
      expect.objectContaining({
        pair_provider_id: null,
        pair_model: null,
      }),
    )
  })
})
