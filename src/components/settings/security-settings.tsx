import './security-settings.css'
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { save } from '@tauri-apps/plugin-dialog'
import { Check, Copy, Download, Eye, EyeOff, ShieldKey } from '@keyline-icons/react/two-tone'
import { Alert } from '@/components/yuerchu-ui/components/alert/alert'
import { Badge } from '@/components/yuerchu-ui/components/badge/badge'
import { Button } from '@/components/yuerchu-ui/components/button/button'
import { ListBoxItem } from '@/components/yuerchu-ui/components/listbox/listbox'
import { PasswordField } from '@/components/yuerchu-ui/components/password-field/password-field'
import { Select } from '@/components/yuerchu-ui/components/select/select'
import { SettingsGroup, SettingsRow } from '@/components/yuerchu-ui/components/settings-list/settings-list'
import { Skeleton } from '@/components/yuerchu-ui/components/skeleton/skeleton'
import { Switch } from '@/components/yuerchu-ui/components/switch/switch'
import { CopyAnnouncement } from '@/components/ui/copy-button'
import { api } from '@/api'
import { useCopy } from '@/hooks/use-copy'
import type { VaultDatabaseExportResponse, VaultRecoveryKeyResponse, VaultStatusInfoResponse } from '@/types'
import { SettingsHeader, SettingsPane } from './primitives'

type PassphraseFormMode = 'none' | 'enable' | 'change' | 'disable' | 'disable-biometric'

const IDLE_TIMEOUT_OPTIONS = ['off', '5', '15', '30', '60'] as const

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`
}

export function SecuritySettings() {
  const { t } = useTranslation()
  const [status, setStatus] = useState<VaultStatusInfoResponse | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [recovery, setRecovery] = useState<VaultRecoveryKeyResponse | null>(null)
  const [revealing, setRevealing] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [actionSuccess, setActionSuccess] = useState<string | null>(null)
  const [exporting, setExporting] = useState(false)
  const [exportResult, setExportResult] = useState<VaultDatabaseExportResponse | null>(null)

  const [passForm, setPassForm] = useState<PassphraseFormMode>('none')
  const [currentPassphrase, setCurrentPassphrase] = useState('')
  const [newPassphrase, setNewPassphrase] = useState('')
  const [confirmPassphrase, setConfirmPassphrase] = useState('')
  const [enableStartupLock, setEnableStartupLock] = useState(true)
  const [passBusy, setPassBusy] = useState(false)
  const [bioBusy, setBioBusy] = useState(false)
  const [policyBusy, setPolicyBusy] = useState(false)
  const [locking, setLocking] = useState(false)

  const keyCopy = useCopy()

  const loadStatus = useCallback(() => {
    setLoadError(null)
    api.vault
      .getStatus()
      .then(setStatus)
      .catch((err: unknown) => setLoadError(String(err)))
  }, [])

  useEffect(() => {
    loadStatus()
  }, [loadStatus])

  const resetPassphraseForm = useCallback(() => {
    setPassForm('none')
    setCurrentPassphrase('')
    setNewPassphrase('')
    setConfirmPassphrase('')
    setEnableStartupLock(true)
  }, [])

  const handleToggleReveal = useCallback(async () => {
    if (recovery) {
      setRecovery(null)
      return
    }
    setRevealing(true)
    setActionError(null)
    try {
      const res = await api.vault.readRecoveryKey()
      setRecovery(res)
    } catch (err: unknown) {
      setActionError(String(err))
    } finally {
      setRevealing(false)
    }
  }, [recovery])

  const handleConfirmBackup = useCallback(async () => {
    if (!recovery) return
    setConfirming(true)
    setActionError(null)
    try {
      const updated = await api.vault.completeRecoveryBackup({
        confirmed_fingerprint: recovery.dek_fingerprint,
      })
      setStatus(updated)
    } catch (err: unknown) {
      setActionError(String(err))
    } finally {
      setConfirming(false)
    }
  }, [recovery])

  const handleExport = useCallback(async () => {
    const path = await save({
      defaultPath: `meridian-backup-${new Date().toISOString().slice(0, 10)}.db`,
      filters: [{ name: 'SQLite Database', extensions: ['db', 'sqlite'] }],
    }).catch(() => null)
    if (!path) return
    setExporting(true)
    setActionError(null)
    setExportResult(null)
    try {
      const res = await api.vault.exportDatabase({ destination_path: path })
      setExportResult(res)
    } catch (err: unknown) {
      setActionError(String(err))
    } finally {
      setExporting(false)
    }
  }, [])

  const handleLockNow = useCallback(async () => {
    setLocking(true)
    setActionError(null)
    try {
      const next = await api.vault.lock()
      setStatus(next)
    } catch (err: unknown) {
      setActionError(String(err))
    } finally {
      setLocking(false)
    }
  }, [])

  const handleEnableBiometric = useCallback(async () => {
    setBioBusy(true)
    setActionError(null)
    setActionSuccess(null)
    try {
      const next = await api.vault.setBiometric({ lock_on_startup: true })
      setStatus(next)
      setActionSuccess(t('settings.security.biometricEnabledMsg'))
    } catch (err: unknown) {
      setActionError(String(err))
    } finally {
      setBioBusy(false)
    }
  }, [t])

  const handleDisableBiometric = useCallback(async () => {
    if (!status) return
    if (status.passphrase_enabled) {
      setActionError(null)
      setActionSuccess(null)
      setPassForm(passForm === 'disable-biometric' ? 'none' : 'disable-biometric')
      return
    }
    setBioBusy(true)
    setActionError(null)
    setActionSuccess(null)
    try {
      const next = await api.vault.removeBiometric({ current_passphrase: null })
      setStatus(next)
      setActionSuccess(t('settings.security.biometricDisabledMsg'))
    } catch (err: unknown) {
      setActionError(String(err))
    } finally {
      setBioBusy(false)
    }
  }, [status, passForm, t])

  const handlePassphraseSubmit = useCallback(
    async (e: FormEvent) => {
      e.preventDefault()
      setActionError(null)
      setActionSuccess(null)
      if ((passForm === 'enable' || passForm === 'change') && newPassphrase !== confirmPassphrase) {
        setActionError(t('vault.passphrase.mismatch'))
        return
      }
      setPassBusy(true)
      try {
        let next: VaultStatusInfoResponse
        if (passForm === 'enable') {
          next = await api.vault.setPassphrase({
            new_passphrase: newPassphrase,
            lock_on_startup: enableStartupLock,
          })
          setActionSuccess(t('settings.security.passphraseEnabledMsg'))
        } else if (passForm === 'change') {
          next = await api.vault.changePassphrase({
            current_passphrase: currentPassphrase,
            new_passphrase: newPassphrase,
          })
          setActionSuccess(t('settings.security.passphraseChangedMsg'))
        } else if (passForm === 'disable') {
          next = await api.vault.removePassphrase({
            current_passphrase: currentPassphrase,
          })
          setActionSuccess(t('settings.security.passphraseDisabledMsg'))
        } else if (passForm === 'disable-biometric') {
          next = await api.vault.removeBiometric({
            current_passphrase: currentPassphrase.trim() || null,
          })
          setActionSuccess(t('settings.security.biometricDisabledMsg'))
        } else {
          return
        }
        setStatus(next)
        resetPassphraseForm()
      } catch (err: unknown) {
        setActionError(String(err))
      } finally {
        setPassBusy(false)
      }
    },
    [passForm, currentPassphrase, newPassphrase, confirmPassphrase, enableStartupLock, resetPassphraseForm, t],
  )

  const handlePolicyPatch = useCallback(
    async (
      patch: Partial<{
        lock_on_startup: boolean
        idle_lock_minutes: number | null
        lock_on_suspend_or_screen_lock: boolean
        defer_idle_lock_during_active_turn: boolean
      }>,
    ) => {
      if (!status) return
      setPolicyBusy(true)
      setActionError(null)
      try {
        const next = await api.vault.updateLockPolicy({
          lock_on_startup: patch.lock_on_startup ?? status.lock_on_startup,
          idle_lock_minutes: patch.idle_lock_minutes !== undefined ? patch.idle_lock_minutes : status.idle_lock_minutes,
          lock_on_suspend_or_screen_lock: patch.lock_on_suspend_or_screen_lock ?? status.lock_on_suspend_or_screen_lock,
          defer_idle_lock_during_active_turn:
            patch.defer_idle_lock_during_active_turn ?? status.defer_idle_lock_during_active_turn,
        })
        setStatus(next)
      } catch (err: unknown) {
        setActionError(String(err))
      } finally {
        setPolicyBusy(false)
      }
    },
    [status],
  )

  const needsBackup = status !== null && status.db_encrypted && status.recovery_key_backed_up_at === null
  const interactiveLockEnabled = status !== null && (status.passphrase_enabled || status.biometric_enabled)
  const idleSelectedKey = status?.idle_lock_minutes ? String(status.idle_lock_minutes) : 'off'
  const biometricTierTone =
    status?.biometric_protection_tier === 'hardware_tpm' ||
    status?.biometric_protection_tier === 'hardware_keystore' ||
    status?.biometric_protection_tier === 'hardware_secure_enclave'
      ? 'success'
      : status?.biometric_protection_tier === 'os_dpapi_fallback'
        ? 'warning'
        : 'neutral'

  return (
    <SettingsPane>
      <SettingsHeader title={t('settings.security.title')} subtitle={t('settings.security.subtitle')} />

      {loadError && (
        <Alert tone="danger" shouldAnnounce heading={t('settings.security.loadError')}>
          {loadError}
        </Alert>
      )}

      {actionError && (
        <Alert tone="danger" shouldAnnounce>
          {actionError}
        </Alert>
      )}

      {actionSuccess && (
        <Alert tone="success" shouldAnnounce>
          {actionSuccess}
        </Alert>
      )}

      {needsBackup && (
        <Alert tone="warning" heading={t('settings.security.backupWarningTitle')}>
          {t('settings.security.backupWarningBody')}
        </Alert>
      )}

      <div className="m-security__stack">
        <SettingsGroup heading={t('settings.security.statusGroup')}>
          <SettingsRow
            label={t('settings.security.dbEncryption')}
            description={t('settings.security.dbEncryptionDesc')}
          >
            {status === null ? (
              <Skeleton width="5rem" />
            ) : (
              <Badge tone={status.db_encrypted ? 'success' : 'warning'}>
                {status.db_encrypted ? t('settings.security.stateEncrypted') : t('settings.security.statePlaintext')}
              </Badge>
            )}
          </SettingsRow>

          <SettingsRow label={t('settings.security.engine')}>
            {status === null ? (
              <Skeleton width="8rem" />
            ) : (
              <span className="m-security__value">SQLCipher {status.cipher_version}</span>
            )}
          </SettingsRow>

          <SettingsRow label={t('settings.security.fingerprint')}>
            {status === null ? (
              <Skeleton width="9rem" />
            ) : (
              <span className="m-security__value m-security__mono">{status.dek_fingerprint || '—'}</span>
            )}
          </SettingsRow>

          <SettingsRow label={t('settings.security.slots')}>
            {status === null ? (
              <Skeleton width="7rem" />
            ) : (
              <span className="m-security__value">
                {status.slots.length > 0 ? status.slots.map((s) => s.id).join(', ') : '—'}
              </span>
            )}
          </SettingsRow>
        </SettingsGroup>

        <SettingsGroup heading={t('settings.security.lockGroup')}>
          <SettingsRow
            label={t('settings.security.biometricLock')}
            description={
              status === null
                ? undefined
                : status.biometric_enabled
                  ? t('settings.security.biometricEnabledDesc')
                  : status.biometric_available
                    ? t('settings.security.biometricAvailableDesc')
                    : (status.biometric_unavailable_reason ?? t('settings.security.biometricUnavailableDesc'))
            }
          >
            {status === null ? (
              <Skeleton width="6rem" />
            ) : (
              <div className="m-security__actions">
                <Badge tone={biometricTierTone}>{t(`vault.tier.${status.biometric_protection_tier}`)}</Badge>
                {status.biometric_enabled ? (
                  <>
                    <Button
                      variant="primary"
                      size="sm"
                      icon={<ShieldKey />}
                      isPending={locking}
                      onPress={() => void handleLockNow()}
                    >
                      {t('settings.security.lockNow')}
                    </Button>
                    <Button variant="ghost" size="sm" isPending={bioBusy} onPress={() => void handleDisableBiometric()}>
                      {t('settings.security.disableBiometric')}
                    </Button>
                  </>
                ) : (
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={<ShieldKey />}
                    isPending={bioBusy}
                    isDisabled={!status.biometric_available}
                    onPress={() => void handleEnableBiometric()}
                  >
                    {t('settings.security.enableBiometric')}
                  </Button>
                )}
              </div>
            )}
          </SettingsRow>

          <SettingsRow
            label={t('settings.security.passphraseLock')}
            description={
              status?.passphrase_enabled
                ? t('settings.security.passphraseLockEnabledDesc')
                : t('settings.security.passphraseLockDisabledDesc')
            }
          >
            {status === null ? (
              <Skeleton width="6rem" />
            ) : status.passphrase_enabled ? (
              <div className="m-security__actions">
                {!status.biometric_enabled && (
                  <Button
                    variant="primary"
                    size="sm"
                    icon={<ShieldKey />}
                    isPending={locking}
                    onPress={() => void handleLockNow()}
                  >
                    {t('settings.security.lockNow')}
                  </Button>
                )}
                <Button
                  variant="secondary"
                  size="sm"
                  onPress={() => {
                    setActionError(null)
                    setActionSuccess(null)
                    setPassForm(passForm === 'change' ? 'none' : 'change')
                  }}
                >
                  {t('settings.security.changePassphrase')}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onPress={() => {
                    setActionError(null)
                    setActionSuccess(null)
                    setPassForm(passForm === 'disable' ? 'none' : 'disable')
                  }}
                >
                  {t('settings.security.disablePassphrase')}
                </Button>
              </div>
            ) : (
              <Button
                variant="secondary"
                size="sm"
                icon={<ShieldKey />}
                onPress={() => {
                  setActionError(null)
                  setActionSuccess(null)
                  setPassForm(passForm === 'enable' ? 'none' : 'enable')
                }}
              >
                {t('settings.security.enablePassphrase')}
              </Button>
            )}
          </SettingsRow>

          {interactiveLockEnabled && (
            <>
              <SettingsRow
                label={t('settings.security.lockOnStartup')}
                description={t('settings.security.lockOnStartupDesc')}
              >
                <Switch
                  aria-label={t('settings.security.lockOnStartup')}
                  isSelected={status.lock_on_startup}
                  isDisabled={policyBusy}
                  onChange={(checked) => void handlePolicyPatch({ lock_on_startup: checked })}
                />
              </SettingsRow>

              <SettingsRow
                label={t('settings.security.idleAutoLock')}
                description={t('settings.security.idleAutoLockDesc')}
              >
                <Select
                  aria-label={t('settings.security.idleAutoLock')}
                  selectedKey={idleSelectedKey}
                  isDisabled={policyBusy}
                  onSelectionChange={(key) => {
                    const raw = String(key)
                    void handlePolicyPatch({ idle_lock_minutes: raw === 'off' ? null : Number(raw) })
                  }}
                >
                  {IDLE_TIMEOUT_OPTIONS.map((opt) => (
                    <ListBoxItem key={opt} id={opt}>
                      {opt === 'off'
                        ? t('settings.security.idleOff')
                        : t('settings.security.idleMinutes', { count: Number(opt) })}
                    </ListBoxItem>
                  ))}
                </Select>
              </SettingsRow>

              <SettingsRow
                label={t('settings.security.lockOnSleep')}
                description={t('settings.security.lockOnSleepDesc')}
              >
                <Switch
                  aria-label={t('settings.security.lockOnSleep')}
                  isSelected={status.lock_on_suspend_or_screen_lock}
                  isDisabled={policyBusy}
                  onChange={(checked) => void handlePolicyPatch({ lock_on_suspend_or_screen_lock: checked })}
                />
              </SettingsRow>

              <SettingsRow
                label={t('settings.security.deferDuringTurn')}
                description={t('settings.security.deferDuringTurnDesc')}
              >
                <Switch
                  aria-label={t('settings.security.deferDuringTurn')}
                  isSelected={status.defer_idle_lock_during_active_turn}
                  isDisabled={policyBusy}
                  onChange={(checked) => void handlePolicyPatch({ defer_idle_lock_during_active_turn: checked })}
                />
              </SettingsRow>
            </>
          )}
        </SettingsGroup>

        {status?.biometric_protection_tier === 'os_dpapi_fallback' && (
          <Alert tone="warning" heading={t('settings.security.dpapiFallbackTitle')}>
            {t('settings.security.dpapiFallbackBody')}
          </Alert>
        )}

        {passForm !== 'none' && (
          <form className="m-security__form" onSubmit={(e) => void handlePassphraseSubmit(e)}>
            {(passForm === 'change' || passForm === 'disable' || passForm === 'disable-biometric') && (
              <PasswordField
                label={t('vault.passphrase.currentLabel')}
                autoComplete="current-password"
                value={currentPassphrase}
                onChange={setCurrentPassphrase}
                isDisabled={passBusy}
              />
            )}
            {(passForm === 'enable' || passForm === 'change') && (
              <>
                <PasswordField
                  label={t('vault.passphrase.newLabel')}
                  description={t('vault.passphrase.minLengthHint')}
                  autoComplete="new-password"
                  value={newPassphrase}
                  onChange={setNewPassphrase}
                  isDisabled={passBusy}
                />
                <PasswordField
                  label={t('vault.passphrase.confirmLabel')}
                  autoComplete="new-password"
                  value={confirmPassphrase}
                  onChange={setConfirmPassphrase}
                  isDisabled={passBusy}
                />
              </>
            )}
            {passForm === 'enable' && (
              <Switch isSelected={enableStartupLock} isDisabled={passBusy} onChange={setEnableStartupLock}>
                {t('settings.security.lockOnStartup')}
              </Switch>
            )}
            <div className="m-security__actions">
              <Button type="submit" variant="primary" size="sm" isPending={passBusy}>
                {passForm === 'enable'
                  ? t('settings.security.confirmEnablePassphrase')
                  : passForm === 'change'
                    ? t('settings.security.confirmChangePassphrase')
                    : passForm === 'disable-biometric'
                      ? t('settings.security.confirmDisableBiometric')
                      : t('settings.security.confirmDisablePassphrase')}
              </Button>
              <Button variant="ghost" size="sm" isDisabled={passBusy} onPress={resetPassphraseForm}>
                {t('common.cancel')}
              </Button>
            </div>
          </form>
        )}

        <SettingsGroup heading={t('settings.security.recoveryGroup')}>
          <SettingsRow
            label={t('settings.security.recoveryKey')}
            description={
              status?.recovery_key_backed_up_at
                ? t('settings.security.recoveryBackedUpAt', {
                    date: new Date(status.recovery_key_backed_up_at).toLocaleString(),
                  })
                : t('settings.security.recoveryNotBackedUp')
            }
          >
            <Button
              variant="secondary"
              size="sm"
              icon={recovery ? <EyeOff /> : <Eye />}
              isPending={revealing}
              onPress={handleToggleReveal}
            >
              {recovery ? t('settings.security.hideRecoveryKey') : t('settings.security.revealRecoveryKey')}
            </Button>
          </SettingsRow>
        </SettingsGroup>

        {recovery && (
          <div className="m-security__key-box" data-slot="recovery-key-box">
            <p className="m-security__key-text">{recovery.recovery_key}</p>
            <div className="m-security__actions">
              <Button
                variant="secondary"
                size="sm"
                icon={keyCopy.copied ? <Check /> : <Copy />}
                onPress={() => void keyCopy.copy(recovery.recovery_key)}
              >
                {keyCopy.copied ? t('common.copied') : t('settings.security.copyRecoveryKey')}
              </Button>
              {status?.recovery_key_backed_up_at === null && (
                <Button variant="primary" size="sm" isPending={confirming} onPress={handleConfirmBackup}>
                  {t('settings.security.confirmBackedUp')}
                </Button>
              )}
              <CopyAnnouncement copied={keyCopy.copied} failure={keyCopy.failure} />
            </div>
            <p className="m-security__note">{t('settings.security.cliRecoveryHint')}</p>
          </div>
        )}

        <SettingsGroup heading={t('settings.security.exportGroup')}>
          <SettingsRow label={t('settings.security.exportPlaintext')} description={t('settings.security.exportDesc')}>
            <Button variant="secondary" size="sm" icon={<Download />} isPending={exporting} onPress={handleExport}>
              {t('settings.security.exportAction')}
            </Button>
          </SettingsRow>
        </SettingsGroup>

        {exportResult && (
          <Alert tone="success" shouldAnnounce heading={t('settings.security.exportSuccessTitle')}>
            {t('settings.security.exportSuccessBody', {
              path: exportResult.destination_path,
              tables: exportResult.tables_verified,
              rows: exportResult.total_rows_verified,
              size: formatBytes(exportResult.exported_bytes),
            })}
          </Alert>
        )}
      </div>
    </SettingsPane>
  )
}
