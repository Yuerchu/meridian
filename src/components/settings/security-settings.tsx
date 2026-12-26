import './security-settings.css'
import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { save } from '@tauri-apps/plugin-dialog'
import { Check, Copy, Download, Eye, EyeOff } from '@keyline-icons/react/two-tone'
import { Alert } from '@/components/yuerchu-ui/components/alert/alert'
import { Badge } from '@/components/yuerchu-ui/components/badge/badge'
import { Button } from '@/components/yuerchu-ui/components/button/button'
import { SettingsGroup, SettingsRow } from '@/components/yuerchu-ui/components/settings-list/settings-list'
import { Skeleton } from '@/components/yuerchu-ui/components/skeleton/skeleton'
import { CopyAnnouncement } from '@/components/ui/copy-button'
import { api } from '@/api'
import { useCopy } from '@/hooks/use-copy'
import type { VaultDatabaseExportResponse, VaultRecoveryKeyResponse, VaultStatusInfoResponse } from '@/types'
import { SettingsHeader, SettingsPane } from './primitives'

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
  const [exporting, setExporting] = useState(false)
  const [exportResult, setExportResult] = useState<VaultDatabaseExportResponse | null>(null)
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

  const needsBackup = status !== null && status.db_encrypted && status.recovery_key_backed_up_at === null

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
