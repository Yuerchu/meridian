import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import i18n from '@/i18n'
import { api } from '@/api'
import { ModelsDevSyncCard } from './models-dev-sync-card'

vi.mock('@/api', () => ({
  api: {
    modelsDev: {
      getStatus: vi.fn(),
      setConfig: vi.fn(),
      sync: vi.fn(),
    },
  },
}))

const mockApi = vi.mocked(api)

beforeAll(async () => {
  await i18n.changeLanguage('en')
})

beforeEach(() => {
  vi.clearAllMocks()
  mockApi.modelsDev.getStatus.mockResolvedValue({
    auto_sync_enabled: false,
    last_sync_at: null,
    snapshot_fetched_at: null,
    snapshot_version: null,
    api_url: 'https://models.dev/api.json',
  })
  mockApi.modelsDev.setConfig.mockImplementation(async ({ auto_sync_enabled }) => ({
    auto_sync_enabled,
    last_sync_at: null,
    snapshot_fetched_at: null,
    snapshot_version: null,
    api_url: 'https://models.dev/api.json',
  }))
  mockApi.modelsDev.sync.mockResolvedValue({
    filled: 2,
    kept: 1,
    ambiguous: 0,
    unmatched: 1,
    synced_at: 1_700_000_000_000,
    snapshot_version: 'snap-1',
  })
})

describe('ModelsDevSyncCard', () => {
  it('discloses the exact outbound URL, defaults off, toggles auto-sync, and runs manual sync', async () => {
    const user = userEvent.setup()
    const onSynced = vi.fn()
    const onOpenBatch = vi.fn()

    render(<ModelsDevSyncCard onSynced={onSynced} onOpenBatch={onOpenBatch} />)

    expect(await screen.findByText(/https:\/\/models\.dev\/api\.json/)).toBeInTheDocument()
    const toggle = screen.getByRole('switch', { name: i18n.t('settings.modelsDev.autoSyncLabel') })
    await waitFor(() => expect(toggle).not.toBeDisabled())
    expect(toggle).not.toBeChecked()
    expect(screen.getByText(i18n.t('settings.modelsDev.neverSynced'))).toBeInTheDocument()

    await user.click(toggle)
    await waitFor(() => expect(mockApi.modelsDev.setConfig).toHaveBeenCalledWith({ auto_sync_enabled: true }))
    expect(toggle).toBeChecked()

    await user.click(screen.getByRole('button', { name: i18n.t('settings.modelsDev.syncNow') }))
    await waitFor(() => expect(mockApi.modelsDev.sync).toHaveBeenCalledWith({ force_refresh: true }))
    expect(onSynced).toHaveBeenCalledTimes(1)
    expect(await screen.findByText(/filled 2, kept 1, unmatched 1/)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: i18n.t('settings.modelsDev.batchCompare') }))
    expect(onOpenBatch).toHaveBeenCalledTimes(1)
  })
})
