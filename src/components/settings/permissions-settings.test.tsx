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
      startShizukuAuthorization: vi.fn(),
      testRootAccess: vi.fn(),
      setPhoneUseConfig: vi.fn(),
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
    shizuku_installed: false,
    shizuku_running: false,
    shizuku_granted: false,
    shizuku_uid: null,
    root_granted: null,
    phone_use_backend: 'accessibility',
    virtual_display_enabled: false,
    default_assistant_granted: false,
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
    mockApi.platform.startShizukuAuthorization.mockResolvedValue(true)
    mockApi.platform.testRootAccess.mockResolvedValue(true)
    mockApi.platform.setPhoneUseConfig.mockResolvedValue(makeStatus())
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
    expect(screen.getByRole('radio', { name: i18n.t('settings.permissions.backend.shizuku') })).toBeDisabled()
    expect(screen.getByRole('radio', { name: i18n.t('settings.permissions.backend.root') })).toBeDisabled()
    expect(screen.getByRole('switch', { name: i18n.t('settings.permissions.virtualDisplay.label') })).toBeDisabled()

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

  it('requests Shizuku authorization and enables VirtualDisplay once Shizuku backend is selected', async () => {
    const user = userEvent.setup()
    mockApi.platform.getAndroidPermissions
      .mockResolvedValueOnce(makeStatus({ shizuku_installed: true, shizuku_running: true, shizuku_granted: false }))
      .mockResolvedValueOnce(
        makeStatus({ shizuku_installed: true, shizuku_running: true, shizuku_granted: true, shizuku_uid: 2000 }),
      )
    mockApi.platform.setPhoneUseConfig.mockResolvedValueOnce(
      makeStatus({
        shizuku_installed: true,
        shizuku_running: true,
        shizuku_granted: true,
        shizuku_uid: 2000,
        phone_use_backend: 'shizuku',
        virtual_display_enabled: false,
      }),
    )

    render(<PermissionsSettings />)

    const requestShizuku = await screen.findByRole('button', { name: i18n.t('settings.permissions.shizuku.request') })
    await user.click(requestShizuku)
    expect(mockApi.platform.startShizukuAuthorization).toHaveBeenCalledTimes(1)

    const shizukuSegment = await screen.findByRole('radio', { name: i18n.t('settings.permissions.backend.shizuku') })
    await waitFor(() => expect(shizukuSegment).not.toBeDisabled())
    await user.click(shizukuSegment)
    expect(mockApi.platform.setPhoneUseConfig).toHaveBeenCalledWith({
      backend: 'shizuku',
      virtual_display_enabled: false,
    })

    await waitFor(() => {
      expect(
        screen.getByRole('switch', { name: i18n.t('settings.permissions.virtualDisplay.label') }),
      ).not.toBeDisabled()
    })
  })

  it('requires explicit risk confirmation before probing Root su', async () => {
    const user = userEvent.setup()
    mockApi.platform.getAndroidPermissions
      .mockResolvedValueOnce(makeStatus())
      .mockResolvedValueOnce(makeStatus({ root_granted: true }))

    render(<PermissionsSettings />)

    const probeBtn = await screen.findByRole('button', { name: i18n.t('settings.permissions.root.request') })
    await user.click(probeBtn)
    // Must not call testRootAccess before the user confirms the dialog.
    expect(mockApi.platform.testRootAccess).not.toHaveBeenCalled()

    const confirmBtn = await screen.findByRole('button', { name: i18n.t('settings.permissions.root.confirmAction') })
    await user.click(confirmBtn)
    await waitFor(() => expect(mockApi.platform.testRootAccess).toHaveBeenCalledTimes(1))
  })

  it('enables hidden VirtualDisplay under the Root backend once Root is granted and selected', async () => {
    const user = userEvent.setup()
    mockApi.platform.getAndroidPermissions.mockResolvedValueOnce(
      makeStatus({ root_granted: true, phone_use_backend: 'root', virtual_display_enabled: false }),
    )
    mockApi.platform.setPhoneUseConfig.mockResolvedValueOnce(
      makeStatus({ root_granted: true, phone_use_backend: 'root', virtual_display_enabled: true }),
    )

    render(<PermissionsSettings />)

    const vdSwitch = await screen.findByRole('switch', {
      name: i18n.t('settings.permissions.virtualDisplay.label'),
    })
    expect(vdSwitch).not.toBeDisabled()
    await user.click(vdSwitch)
    expect(mockApi.platform.setPhoneUseConfig).toHaveBeenCalledWith({
      backend: 'root',
      virtual_display_enabled: true,
    })
  })
})
