import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import i18n from '@/i18n'
import { api } from '@/api'
import { decimal } from '@/lib/decimal'
import { ModelsDevBatchDrawer } from './models-dev-batch-drawer'
import type { ModelsDevBatchPreviewResponse } from '@/types'

vi.mock('@/api', () => ({
  api: {
    modelsDev: {
      fetchBatchPreview: vi.fn(),
      applyBatchPrices: vi.fn(),
    },
  },
}))

const mockApi = vi.mocked(api)

const PREVIEW: ModelsDevBatchPreviewResponse = {
  snapshot_version: 'snap-v42',
  snapshot_fetched_at: 1_700_000_000_000,
  items: [
    {
      config_id: 'cfg-unpriced',
      provider_id: 'p-anth',
      provider_name: 'Anthropic',
      model_id: 'claude-sonnet-5',
      profile_id: 'prof-unpriced',
      profile_name: 'Claude Sonnet 5',
      profile_model_count: 1,
      profile_updated_at: 101,
      config_updated_at: 201,
      source_status: 'unpriced',
      capability_source_status: 'unset',
      match_status: 'matched',
      models_dev_provider_id: 'anthropic',
      models_dev_model_id: 'claude-sonnet-5',
      current_pricing: {
        input_price: null,
        output_price: null,
        cache_read_price: null,
        cache_write_price: null,
        pricing_tiers: [],
      },
      proposed_pricing: {
        input_price: decimal('3'),
        output_price: decimal('15'),
        cache_read_price: decimal('0.3'),
        cache_write_price: decimal('3.75'),
        pricing_tiers: [],
      },
      current_context_window: 200_000,
      proposed_context_window: 1_000_000,
      current_max_output_tokens: 64_000,
      proposed_max_output_tokens: 64_000,
      current_derived_capabilities: null,
      proposed_derived_capabilities: {
        supports_thinking: true,
        thinking_style: 'adaptive',
        supported_efforts: ['low', 'medium', 'high', 'max'],
      },
      has_price_diff: true,
      has_limit_diff: true,
      has_capability_diff: true,
      has_diff: true,
      can_apply: true,
    },
    {
      config_id: 'cfg-manual',
      provider_id: 'p-anth',
      provider_name: 'Anthropic',
      model_id: 'claude-haiku-5',
      profile_id: 'prof-manual',
      profile_name: 'Claude Haiku 5',
      profile_model_count: 1,
      profile_updated_at: 102,
      config_updated_at: 202,
      source_status: 'manual',
      capability_source_status: 'manual',
      match_status: 'matched',
      models_dev_provider_id: 'anthropic',
      models_dev_model_id: 'claude-haiku-5',
      current_pricing: {
        input_price: decimal('1'),
        output_price: decimal('5'),
        cache_read_price: null,
        cache_write_price: null,
        pricing_tiers: [],
      },
      proposed_pricing: {
        input_price: decimal('0.8'),
        output_price: decimal('4'),
        cache_read_price: decimal('0.08'),
        cache_write_price: decimal('1'),
        pricing_tiers: [],
      },
      current_context_window: 200_000,
      proposed_context_window: 200_000,
      current_max_output_tokens: 64_000,
      proposed_max_output_tokens: 64_000,
      current_derived_capabilities: null,
      proposed_derived_capabilities: null,
      has_price_diff: true,
      has_limit_diff: false,
      has_capability_diff: false,
      has_diff: true,
      can_apply: true,
    },
    {
      config_id: 'cfg-relay',
      provider_id: 'p-relay',
      provider_name: 'My Relay',
      model_id: 'gpt-5.6',
      profile_id: 'prof-relay',
      profile_name: 'GPT-5.6',
      profile_model_count: 1,
      profile_updated_at: 103,
      config_updated_at: 203,
      source_status: 'relay_override',
      capability_source_status: 'unset',
      match_status: 'unmatched_provider',
      models_dev_provider_id: null,
      models_dev_model_id: null,
      current_pricing: {
        input_price: decimal('2'),
        output_price: decimal('10'),
        cache_read_price: null,
        cache_write_price: null,
        pricing_tiers: [],
      },
      proposed_pricing: null,
      current_context_window: 400_000,
      proposed_context_window: null,
      current_max_output_tokens: 128_000,
      proposed_max_output_tokens: null,
      current_derived_capabilities: null,
      proposed_derived_capabilities: null,
      has_price_diff: false,
      has_limit_diff: false,
      has_capability_diff: false,
      has_diff: false,
      can_apply: false,
    },
  ],
}

beforeAll(async () => {
  await i18n.changeLanguage('en')
})

beforeEach(() => {
  vi.clearAllMocks()
  mockApi.modelsDev.fetchBatchPreview.mockResolvedValue(PREVIEW)
  mockApi.modelsDev.applyBatchPrices.mockResolvedValue({
    applied_profiles: 1,
    applied_configs: 1,
  })
})

describe('ModelsDevBatchDrawer', () => {
  it('starts with nothing checked, disables relay overrides, and applies only checked rows with snapshot version and scopes', async () => {
    const user = userEvent.setup()
    const onApplied = vi.fn()

    render(<ModelsDevBatchDrawer isOpen onOpenChange={vi.fn()} providerId={null} onApplied={onApplied} />)

    expect(await screen.findByText('claude-sonnet-5')).toBeInTheDocument()
    expect(screen.getByText(i18n.t('settings.modelsDev.sourceUnpriced'))).toBeInTheDocument()
    expect(screen.getByText(i18n.t('settings.modelsDev.sourceManual'))).toBeInTheDocument()
    expect(screen.getByText(i18n.t('settings.modelsDev.sourceRelayOverride'))).toBeInTheDocument()

    const applyBtn = screen.getByRole('button', {
      name: i18n.t('settings.modelsDev.applySelected', { count: 0 }),
    })
    expect(applyBtn).toBeDisabled()

    const relayCheckbox = screen.getByRole('checkbox', { name: 'My Relay / gpt-5.6' })
    expect(relayCheckbox).toBeDisabled()

    const unpricedCheckbox = screen.getByRole('checkbox', { name: 'Anthropic / claude-sonnet-5' })
    await user.click(unpricedCheckbox)

    const enabledApplyBtn = screen.getByRole('button', {
      name: i18n.t('settings.modelsDev.applySelected', { count: 1 }),
    })
    expect(enabledApplyBtn).not.toBeDisabled()
    await user.click(enabledApplyBtn)

    await waitFor(() =>
      expect(mockApi.modelsDev.applyBatchPrices).toHaveBeenCalledWith({
        snapshot_version: 'snap-v42',
        items: [
          {
            config_id: 'cfg-unpriced',
            profile_id: 'prof-unpriced',
            expected_profile_updated_at: 101,
            expected_config_updated_at: 201,
            apply_prices: true,
            apply_limits: true,
            apply_capabilities: true,
          },
        ],
      }),
    )
    expect(onApplied).toHaveBeenCalledTimes(1)
  })

  it('respects unchecked scope toggles when applying', async () => {
    const user = userEvent.setup()

    render(<ModelsDevBatchDrawer isOpen onOpenChange={vi.fn()} providerId={null} onApplied={vi.fn()} />)
    expect(await screen.findByText('claude-sonnet-5')).toBeInTheDocument()

    // Uncheck prices & limits — only capabilities should be applied
    await user.click(screen.getByRole('checkbox', { name: i18n.t('settings.modelsDev.scopePrices') }))
    await user.click(screen.getByRole('checkbox', { name: i18n.t('settings.modelsDev.scopeLimits') }))

    // claude-haiku-5 only has a price diff, so it should now be disabled
    expect(screen.getByRole('checkbox', { name: 'Anthropic / claude-haiku-5' })).toBeDisabled()

    await user.click(screen.getByRole('checkbox', { name: 'Anthropic / claude-sonnet-5' }))
    await user.click(screen.getByRole('button', { name: i18n.t('settings.modelsDev.applySelected', { count: 1 }) }))

    await waitFor(() =>
      expect(mockApi.modelsDev.applyBatchPrices).toHaveBeenCalledWith({
        snapshot_version: 'snap-v42',
        items: [
          {
            config_id: 'cfg-unpriced',
            profile_id: 'prof-unpriced',
            expected_profile_updated_at: 101,
            expected_config_updated_at: 201,
            apply_prices: false,
            apply_limits: false,
            apply_capabilities: true,
          },
        ],
      }),
    )
  })
})
