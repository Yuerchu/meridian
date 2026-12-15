import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { api } from '@/api'
import i18n from '@/i18n'
import type { AndroidPermissionsInfoResponse } from '@/types'
import { PermissionsSettings } from './permissions-settings'

vi.mock('./android-file-access', () => ({ AndroidFileAccess: () => <div data-testid="android-file-access" /> }))
vi.mock('@/api', () => ({
  api: {
    platform: {
      getAndroidPermissions: vi.fn(),
      openAndroidPermissionSettings: vi.fn(),
      startMediaProjection: vi.fn(),
      stopMediaProjection: vi.fn(),
    },
  },
}))

const mockApi = vi.mocked(api)

function makeStatus(overrides: Partial<AndroidPermissionsInfoResponse> = {}): AndroidPermissionsInfoResponse {
  return {
    accessibility_enabled: false,
    media_projection_active: false,
    notifications_granted: false,
    promoted_notifications_granted: false,
    manage_storage_granted: false,
    microphone_granted: false,
    camera_granted: false,
    api_level: 36,
    ...overrides,
  }
}

describe('PermissionsSettings', () => {
  beforeAll(async () => {
    await i18n.changeLanguage('en')
  })

  beforeEach(() => {
    vi.clearAllMocks()
    mockApi.platform.openAndroidPermissionSettings.mockResolvedValue(undefined)
    mockApi.platform.startMediaProjection.mockResolvedValue(true)
    mockApi.platform.stopMediaProjection.mockResolvedValue(undefined)
  })

  it('greys out dependent controls until prerequisite OS permissions are granted, and refreshes on resume', async () => {
    const user = userEvent.setup()
    mockApi.platform.getAndroidPermissions.mockResolvedValueOnce(makeStatus())

    render(<PermissionsSettings />)

    // Dependent controls are disabled when prerequisite OS grants are missing.
    const startProjectionBtn = await screen.findByRole('button', {
      name: i18n.t('settings.permissions.mediaProjection.start'),
    })
    expect(startProjectionBtn).toBeDisabled()

    // Clicking accessibility opens the exact OS accessibility settings page.
    const openButtons = screen.getAllByRole('button', { name: i18n.t('settings.permissions.action.openSettings') })
    await user.click(openButtons[0])
    expect(mockApi.platform.openAndroidPermissionSettings).toHaveBeenCalledWith({ target: 'accessibility' })

    // Simulate returning from Android settings with accessibility + notifications granted.
    mockApi.platform.getAndroidPermissions.mockResolvedValueOnce(
      makeStatus({ accessibility_enabled: true, notifications_granted: true }),
    )
    window.dispatchEvent(new Event('focus'))

    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: i18n.t('settings.permissions.mediaProjection.start') }),
      ).not.toBeDisabled()
    })
  })

  it('starts and immediately revokes a MediaProjection session from the same row', async () => {
    const user = userEvent.setup()
    mockApi.platform.getAndroidPermissions
      .mockResolvedValueOnce(makeStatus({ accessibility_enabled: true, media_projection_active: false }))
      .mockResolvedValueOnce(makeStatus({ accessibility_enabled: true, media_projection_active: true }))
      .mockResolvedValueOnce(makeStatus({ accessibility_enabled: true, media_projection_active: false }))

    render(<PermissionsSettings />)

    const startBtn = await screen.findByRole('button', {
      name: i18n.t('settings.permissions.mediaProjection.start'),
    })
    await user.click(startBtn)
    expect(mockApi.platform.startMediaProjection).toHaveBeenCalledTimes(1)

    const stopBtn = await screen.findByRole('button', {
      name: i18n.t('settings.permissions.mediaProjection.stop'),
    })
    await user.click(stopBtn)
    expect(mockApi.platform.stopMediaProjection).toHaveBeenCalledTimes(1)

    await screen.findByRole('button', { name: i18n.t('settings.permissions.mediaProjection.start') })
  })

  it('always allows revoking an active MediaProjection even if accessibility was later turned off', async () => {
    mockApi.platform.getAndroidPermissions.mockResolvedValueOnce(
      makeStatus({ accessibility_enabled: false, media_projection_active: true }),
    )

    render(<PermissionsSettings />)

    const stopBtn = await screen.findByRole('button', {
      name: i18n.t('settings.permissions.mediaProjection.stop'),
    })
    expect(stopBtn).not.toBeDisabled()
  })
})
