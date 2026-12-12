import './models-dev-sync-card.css'
import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ListChecks, RefreshCw } from '@keyline-icons/react/two-tone'
import { api } from '@/api'
import { Alert } from '@/components/yuerchu-ui/components/alert/alert'
import { Button } from '@/components/yuerchu-ui/components/button/button'
import { SettingsGroup, SettingsRow } from '@/components/yuerchu-ui/components/settings-list/settings-list'
import { Switch } from '@/components/yuerchu-ui/components/switch/switch'
import type { ModelsDevStatusInfoResponse, ModelsDevSyncReportResponse } from '@/types'

function formatTimestamp(ms: number | null, locale: string, neverLabel: string): string {
  if (ms === null) return neverLabel
  return new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(ms))
}

export function ModelsDevSyncCard({
  onSynced,
  onOpenBatch,
}: {
  onSynced: () => Promise<void> | void
  onOpenBatch: () => void
}) {
  const { t, i18n } = useTranslation()
  const locale = i18n.resolvedLanguage ?? i18n.language
  const [status, setStatus] = useState<ModelsDevStatusInfoResponse | null>(null)
  const [saving, setSaving] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [lastReport, setLastReport] = useState<ModelsDevSyncReportResponse | null>(null)
  const [error, setError] = useState<string | null>(null)

  const loadStatus = useCallback(async () => {
    try {
      const next = await api.modelsDev.getStatus()
      setStatus(next)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    }
  }, [])

  useEffect(() => {
    void loadStatus()
  }, [loadStatus])

  const handleToggle = useCallback(async (enabled: boolean) => {
    setSaving(true)
    setError(null)
    try {
      const next = await api.modelsDev.setConfig({ auto_sync_enabled: enabled })
      setStatus(next)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setSaving(false)
    }
  }, [])

  const handleSyncNow = useCallback(async () => {
    if (syncing) return
    setSyncing(true)
    setError(null)
    try {
      const report = await api.modelsDev.sync({ force_refresh: true })
      setLastReport(report)
      await loadStatus()
      await onSynced()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setSyncing(false)
    }
  }, [syncing, loadStatus, onSynced])

  const apiUrl = status?.api_url ?? 'https://models.dev/api.json'
  const lastSyncText = formatTimestamp(status?.last_sync_at ?? null, locale, t('settings.modelsDev.neverSynced'))

  return (
    <div data-slot="models-dev-sync-card" className="m-models-dev-sync">
      <SettingsGroup
        heading={t('settings.modelsDev.sectionTitle')}
        description={t('settings.modelsDev.privacyNotice', { url: apiUrl })}
        headingLevel={3}
      >
        <SettingsRow label={t('settings.modelsDev.autoSyncLabel')} description={t('settings.modelsDev.autoSyncHint')}>
          <Switch
            data-slot="models-dev-auto-sync-switch"
            aria-label={t('settings.modelsDev.autoSyncLabel')}
            isSelected={status?.auto_sync_enabled ?? false}
            isDisabled={status === null || saving}
            onChange={(next) => void handleToggle(next)}
          />
        </SettingsRow>
        <SettingsRow label={t('settings.modelsDev.lastSyncLabel')} description={lastSyncText}>
          <div className="m-models-dev-sync__actions">
            <Button
              data-slot="models-dev-sync-now-btn"
              size="sm"
              variant="secondary"
              icon={<RefreshCw />}
              isPending={syncing}
              onPress={() => void handleSyncNow()}
            >
              {t('settings.modelsDev.syncNow')}
            </Button>
            <Button
              data-slot="models-dev-batch-open-btn"
              size="sm"
              variant="secondary"
              icon={<ListChecks />}
              onPress={onOpenBatch}
            >
              {t('settings.modelsDev.batchCompare')}
            </Button>
          </div>
        </SettingsRow>
      </SettingsGroup>

      {lastReport !== null && (
        <p data-slot="models-dev-sync-summary" role="status" className="m-models-dev-sync__status">
          {lastReport.ambiguous > 0
            ? t('settings.modelsDev.syncSummaryWithAmbiguous', {
                filled: lastReport.filled,
                kept: lastReport.kept,
                ambiguous: lastReport.ambiguous,
                unmatched: lastReport.unmatched,
              })
            : t('settings.modelsDev.syncSummary', {
                filled: lastReport.filled,
                kept: lastReport.kept,
                unmatched: lastReport.unmatched,
              })}
        </p>
      )}

      {error !== null && (
        <Alert data-slot="models-dev-sync-error" tone="danger" shouldAnnounce>
          {error}
        </Alert>
      )}
    </div>
  )
}
