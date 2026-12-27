import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { VaultLockScreen } from './vault-lock-screen'
import { wipeSensitiveStores } from '@/lib/vault-reset'
import { useConversationStore } from '@/stores/conversation-store'
import { usePlanReviewStore } from '@/stores/plan-review-store'
import { useBoardStore } from '@/stores/board-store'
import type { VaultStatusInfoResponse } from '@/types'

const vaultMocks = vi.hoisted(() => ({
  unlockWithPassphrase: vi.fn(),
  unlockWithBiometric: vi.fn(),
  recoverWithRecoveryKey: vi.fn(),
  verifyDatabase: vi.fn(),
  exportDatabaseWithRecoveryKey: vi.fn(),
}))

vi.mock('@/api', () => ({ api: { vault: vaultMocks } }))
vi.mock('@tauri-apps/plugin-dialog', () => ({ save: vi.fn() }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

const baseLockedStatus: VaultStatusInfoResponse = {
  session_state: 'locked',
  lock_reason: 'manual',
  recovery_reason: null,
  db_encrypted: true,
  format: 'sqlcipher4-rawkey-v1',
  cipher_version: '4.20.0 community',
  dek_fingerprint: 'AAAA-BBBB-CCCC-DDDD',
  recovery_key_backed_up_at: 1000,
  slots: [{ id: 'user-passphrase', kdf_kind: 'passphrase_scrypt' }],
  passphrase_enabled: true,
  biometric_enabled: false,
  biometric_available: true,
  biometric_provider: 'windows_tpm_hello',
  biometric_protection_tier: 'hardware_tpm',
  biometric_tpm_present: true,
  biometric_unavailable_reason: null,
  lock_on_startup: true,
  idle_lock_minutes: 15,
  lock_on_suspend_or_screen_lock: true,
  defer_idle_lock_during_active_turn: true,
}

describe('VaultLockScreen & store wipe', () => {
  beforeEach(() => {
    vi.resetAllMocks()
  })

  it('unlocks with passphrase and invokes onUnlocked', async () => {
    const unlockedStatus: VaultStatusInfoResponse = {
      ...baseLockedStatus,
      session_state: 'unlocked',
      lock_reason: null,
    }
    vaultMocks.unlockWithPassphrase.mockResolvedValue(unlockedStatus)
    const onUnlocked = vi.fn()

    render(<VaultLockScreen status={baseLockedStatus} onUnlocked={onUnlocked} />)
    const input = screen.getByLabelText('vault.lock.passphraseLabel')
    fireEvent.change(input, { target: { value: 'my-secret-passphrase' } })
    fireEvent.submit(input.closest('form')!)

    await waitFor(() => {
      expect(vaultMocks.unlockWithPassphrase).toHaveBeenCalledWith({ passphrase: 'my-secret-passphrase' })
      expect(onUnlocked).toHaveBeenCalledWith(unlockedStatus)
    })
  })

  it('unlocks with platform biometrics when enrolled', async () => {
    const bioLocked: VaultStatusInfoResponse = {
      ...baseLockedStatus,
      passphrase_enabled: false,
      biometric_enabled: true,
      slots: [{ id: 'platform-biometric', kdf_kind: 'windows_tpm_hello' }],
    }
    const unlockedStatus: VaultStatusInfoResponse = {
      ...bioLocked,
      session_state: 'unlocked',
      lock_reason: null,
    }
    vaultMocks.unlockWithBiometric.mockResolvedValue(unlockedStatus)
    const onUnlocked = vi.fn()

    render(<VaultLockScreen status={bioLocked} onUnlocked={onUnlocked} />)
    fireEvent.click(screen.getByRole('button', { name: 'vault.lock.unlockWithBiometric' }))

    await waitFor(() => {
      expect(vaultMocks.unlockWithBiometric).toHaveBeenCalledTimes(1)
      expect(onUnlocked).toHaveBeenCalledWith(unlockedStatus)
    })
  })

  it('renders Safe Mode directly when needs_recovery and verifies DB with Recovery Key', async () => {
    const safeStatus: VaultStatusInfoResponse = {
      ...baseLockedStatus,
      session_state: 'needs_recovery',
      recovery_reason: 'local.vault missing',
    }
    vaultMocks.verifyDatabase.mockResolvedValue({
      integrity_ok: true,
      cipher_version: '4.20.0 community',
      table_count: 60,
      dek_fingerprint: 'AAAA-BBBB-CCCC-DDDD',
    })

    render(<VaultLockScreen status={safeStatus} onUnlocked={vi.fn()} />)
    expect(screen.getByText('local.vault missing')).toBeTruthy()

    const keyInput = screen.getByLabelText('vault.recovery.keyLabel')
    fireEvent.change(keyInput, { target: { value: 'MRK1-TEST-KEY' } })
    fireEvent.click(screen.getByRole('button', { name: 'vault.recovery.verifyAction' }))

    await waitFor(() => {
      expect(vaultMocks.verifyDatabase).toHaveBeenCalledWith({ recovery_key: 'MRK1-TEST-KEY' })
      expect(screen.getByText('vault.recovery.verifyOkTitle')).toBeTruthy()
    })
  })

  it('wipeSensitiveStores clears conversation, plan-review, and board state', () => {
    useConversationStore.setState({
      activeId: 'conv-1',
      attentionOrder: ['att-1'],
    })
    usePlanReviewStore.setState({ activeReviewId: 'rev-1' })
    useBoardStore.setState({ loaded: true, focused: 'task-1' })

    wipeSensitiveStores()

    expect(useConversationStore.getState().activeId).toBeNull()
    expect(useConversationStore.getState().conversations).toEqual([])
    expect(useConversationStore.getState().attentionOrder).toEqual([])
    expect(usePlanReviewStore.getState().activeReviewId).toBeNull()
    expect(useBoardStore.getState().loaded).toBe(false)
    expect(useBoardStore.getState().focused).toBeNull()
  })
})
