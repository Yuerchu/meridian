import './vault-lock-screen.css'
import { useCallback, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { save } from '@tauri-apps/plugin-dialog'
import { CircleCheck, Download, ShieldKey, TriangleAlert } from '@keyline-icons/react/two-tone'
import { Alert } from '@/components/yuerchu-ui/components/alert/alert'
import { Badge } from '@/components/yuerchu-ui/components/badge/badge'
import { Button } from '@/components/yuerchu-ui/components/button/button'
import { PasswordField } from '@/components/yuerchu-ui/components/password-field/password-field'
import { TextField } from '@/components/yuerchu-ui/components/text-field/text-field'
import { api } from '@/api'
import type { VaultDatabaseExportResponse, VaultStatusInfoResponse, VaultVerifyResponse } from '@/types'

export interface VaultLockScreenProps {
  status: VaultStatusInfoResponse
  onUnlocked: (nextStatus: VaultStatusInfoResponse) => void
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`
}

export function VaultLockScreen({ status, onUnlocked }: VaultLockScreenProps) {
  const { t } = useTranslation()
  const isSafeMode = status.session_state === 'needs_recovery'
  const [recoveryMode, setRecoveryMode] = useState(isSafeMode)

  const [passphrase, setPassphrase] = useState('')
  const [recoveryKey, setRecoveryKey] = useState('')
  const [newPassphrase, setNewPassphrase] = useState('')
  const [confirmPassphrase, setConfirmPassphrase] = useState('')

  const [busy, setBusy] = useState<'unlock' | 'biometric' | 'recover' | 'verify' | 'export' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [verifyResult, setVerifyResult] = useState<VaultVerifyResponse | null>(null)
  const [exportResult, setExportResult] = useState<VaultDatabaseExportResponse | null>(null)

  const showRecovery = isSafeMode || recoveryMode

  const handleBiometricUnlock = useCallback(async () => {
    setBusy('biometric')
    setError(null)
    try {
      const next = await api.vault.unlockWithBiometric()
      onUnlocked(next)
    } catch (err: unknown) {
      setError(String(err))
    } finally {
      setBusy(null)
    }
  }, [onUnlocked])

  const handlePassphraseUnlock = useCallback(
    async (e?: FormEvent) => {
      e?.preventDefault()
      if (!passphrase.trim()) {
        setError(t('vault.lock.passphraseRequired'))
        return
      }
      setBusy('unlock')
      setError(null)
      try {
        const next = await api.vault.unlockWithPassphrase({ passphrase })
        setPassphrase('')
        onUnlocked(next)
      } catch (err: unknown) {
        setError(String(err))
      } finally {
        setBusy(null)
      }
    },
    [passphrase, onUnlocked, t],
  )

  const handleRecover = useCallback(
    async (e?: FormEvent) => {
      e?.preventDefault()
      if (!recoveryKey.trim()) {
        setError(t('vault.recovery.keyRequired'))
        return
      }
      if (newPassphrase.trim() && newPassphrase !== confirmPassphrase) {
        setError(t('vault.passphrase.mismatch'))
        return
      }
      setBusy('recover')
      setError(null)
      try {
        const next = await api.vault.recoverWithRecoveryKey({
          recovery_key: recoveryKey.trim(),
          new_passphrase: newPassphrase.trim() ? newPassphrase.trim() : null,
        })
        setRecoveryKey('')
        setNewPassphrase('')
        setConfirmPassphrase('')
        onUnlocked(next)
      } catch (err: unknown) {
        setError(String(err))
      } finally {
        setBusy(null)
      }
    },
    [recoveryKey, newPassphrase, confirmPassphrase, onUnlocked, t],
  )

  const handleVerify = useCallback(async () => {
    if (!recoveryKey.trim()) {
      setError(t('vault.recovery.keyRequired'))
      return
    }
    setBusy('verify')
    setError(null)
    setVerifyResult(null)
    try {
      const res = await api.vault.verifyDatabase({ recovery_key: recoveryKey.trim() })
      setVerifyResult(res)
    } catch (err: unknown) {
      setError(String(err))
    } finally {
      setBusy(null)
    }
  }, [recoveryKey, t])

  const handleRecoveryExport = useCallback(async () => {
    if (!recoveryKey.trim()) {
      setError(t('vault.recovery.keyRequired'))
      return
    }
    const path = await save({
      defaultPath: `meridian-recovery-${new Date().toISOString().slice(0, 10)}.db`,
      filters: [{ name: 'SQLite Database', extensions: ['db', 'sqlite'] }],
    }).catch(() => null)
    if (!path) return
    setBusy('export')
    setError(null)
    setExportResult(null)
    try {
      const res = await api.vault.exportDatabaseWithRecoveryKey({
        recovery_key: recoveryKey.trim(),
        destination_path: path,
      })
      setExportResult(res)
    } catch (err: unknown) {
      setError(String(err))
    } finally {
      setBusy(null)
    }
  }, [recoveryKey, t])

  return (
    <main className="m-vault-screen" data-testid="vault-lock-screen" data-mode={showRecovery ? 'recovery' : 'locked'}>
      <section className="m-vault-screen__card">
        <header className="m-vault-screen__header">
          <div className="m-vault-screen__title-row">
            <h1 className="m-vault-screen__title">
              {showRecovery ? <TriangleAlert /> : <ShieldKey />}
              {isSafeMode
                ? t('vault.safeMode.title')
                : showRecovery
                  ? t('vault.recovery.title')
                  : t('vault.lock.title')}
            </h1>
            <Badge tone={isSafeMode ? 'warning' : 'neutral'}>
              {isSafeMode ? t('vault.safeMode.badge') : t('vault.lock.badge')}
            </Badge>
          </div>
          <p className="m-vault-screen__subtitle">
            {isSafeMode
              ? t('vault.safeMode.subtitle')
              : showRecovery
                ? t('vault.recovery.subtitle')
                : t('vault.lock.subtitle')}
          </p>
        </header>

        {isSafeMode && status.recovery_reason && (
          <Alert tone="warning" heading={t('vault.safeMode.reasonHeading')}>
            {status.recovery_reason}
          </Alert>
        )}

        {error && (
          <Alert tone="danger" shouldAnnounce>
            {error}
          </Alert>
        )}

        {verifyResult && (
          <Alert tone="success" shouldAnnounce heading={t('vault.recovery.verifyOkTitle')}>
            {t('vault.recovery.verifyOkBody', {
              tables: verifyResult.table_count,
              version: verifyResult.cipher_version,
              fingerprint: verifyResult.dek_fingerprint,
            })}
          </Alert>
        )}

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

        {!showRecovery ? (
          <div className="m-vault-screen__form">
            {status.biometric_enabled && (
              <div className="m-vault-screen__biometric">
                <div className="m-vault-screen__actions">
                  <Button
                    variant="primary"
                    icon={<ShieldKey />}
                    isPending={busy === 'biometric'}
                    isDisabled={busy !== null && busy !== 'biometric'}
                    onPress={() => void handleBiometricUnlock()}
                  >
                    {t('vault.lock.unlockWithBiometric')}
                  </Button>
                  <Badge
                    tone={
                      status.biometric_protection_tier === 'hardware_tpm' ||
                      status.biometric_protection_tier === 'hardware_keystore' ||
                      status.biometric_protection_tier === 'hardware_secure_enclave'
                        ? 'success'
                        : 'warning'
                    }
                  >
                    {t(`vault.tier.${status.biometric_protection_tier}`)}
                  </Badge>
                </div>
                {!status.passphrase_enabled && (
                  <div className="m-vault-screen__actions">
                    <Button
                      variant="ghost"
                      isDisabled={busy !== null}
                      onPress={() => {
                        setError(null)
                        setRecoveryMode(true)
                      }}
                    >
                      {t('vault.lock.useRecoveryKey')}
                    </Button>
                  </div>
                )}
              </div>
            )}

            {(status.passphrase_enabled || !status.biometric_enabled) && (
              <form className="m-vault-screen__form" onSubmit={(e) => void handlePassphraseUnlock(e)}>
                <PasswordField
                  label={t('vault.lock.passphraseLabel')}
                  autoComplete="current-password"
                  value={passphrase}
                  onChange={setPassphrase}
                  isDisabled={busy !== null}
                  autoFocus={!status.biometric_enabled}
                />
                <div className="m-vault-screen__actions">
                  <Button
                    type="submit"
                    variant={status.biometric_enabled ? 'secondary' : 'primary'}
                    isPending={busy === 'unlock'}
                    isDisabled={busy !== null && busy !== 'unlock'}
                  >
                    {t('vault.lock.unlockAction')}
                  </Button>
                  <Button
                    variant="ghost"
                    isDisabled={busy !== null}
                    onPress={() => {
                      setError(null)
                      setRecoveryMode(true)
                    }}
                  >
                    {t('vault.lock.useRecoveryKey')}
                  </Button>
                </div>
              </form>
            )}
          </div>
        ) : (
          <form className="m-vault-screen__form" onSubmit={(e) => void handleRecover(e)}>
            <TextField
              label={t('vault.recovery.keyLabel')}
              description={t('vault.recovery.keyDesc')}
              placeholder="MRK1-XXXX-XXXX-..."
              value={recoveryKey}
              onChange={setRecoveryKey}
              isDisabled={busy !== null}
              autoFocus
            />
            <PasswordField
              label={t('vault.recovery.newPassphraseLabel')}
              description={t('vault.recovery.newPassphraseDesc')}
              autoComplete="new-password"
              value={newPassphrase}
              onChange={setNewPassphrase}
              isDisabled={busy !== null}
            />
            {newPassphrase.trim().length > 0 && (
              <PasswordField
                label={t('vault.passphrase.confirmLabel')}
                autoComplete="new-password"
                value={confirmPassphrase}
                onChange={setConfirmPassphrase}
                isDisabled={busy !== null}
              />
            )}
            <div className="m-vault-screen__actions">
              <Button
                type="submit"
                variant="primary"
                isPending={busy === 'recover'}
                isDisabled={busy !== null && busy !== 'recover'}
              >
                {t('vault.recovery.unlockAndRepair')}
              </Button>
              <Button
                variant="secondary"
                icon={<CircleCheck />}
                isPending={busy === 'verify'}
                isDisabled={busy !== null && busy !== 'verify'}
                onPress={() => void handleVerify()}
              >
                {t('vault.recovery.verifyAction')}
              </Button>
              <Button
                variant="secondary"
                icon={<Download />}
                isPending={busy === 'export'}
                isDisabled={busy !== null && busy !== 'export'}
                onPress={() => void handleRecoveryExport()}
              >
                {t('vault.recovery.exportAction')}
              </Button>
              {!isSafeMode && (
                <Button
                  variant="ghost"
                  isDisabled={busy !== null}
                  onPress={() => {
                    setError(null)
                    setRecoveryMode(false)
                  }}
                >
                  {t('vault.recovery.backToPassphrase')}
                </Button>
              )}
            </div>
          </form>
        )}

        <footer className="m-vault-screen__footer">
          <p className="m-vault-screen__meta">
            SQLCipher {status.cipher_version}
            {status.dek_fingerprint ? (
              <>
                {' · '}
                <span className="m-vault-screen__mono">{status.dek_fingerprint}</span>
              </>
            ) : null}
          </p>
        </footer>
      </section>
    </main>
  )
}
