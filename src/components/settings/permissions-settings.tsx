import './permissions-settings.css'
import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Alert } from '@/components/yuerchu-ui/components/alert/alert'
import { Badge } from '@/components/yuerchu-ui/components/badge/badge'
import { Button } from '@/components/yuerchu-ui/components/button/button'
import { SettingsGroup, SettingsRow } from '@/components/yuerchu-ui/components/settings-list/settings-list'
import { api } from '@/api'
import type { AndroidPermissionsInfoResponse, AndroidPermissionTarget } from '@/types'
import { AndroidFileAccess } from './android-file-access'
import { SettingsHeader, SettingsPane, SettingsSkeleton } from './primitives'

/**
 * Unified Android permissions & consent disclosure panel.
 *
 * Single source of truth: every OS-managed permission links directly to the
 * corresponding Android system page so the user grants or revokes it at the OS
 * boundary. Returning to Meridian re-queries live OS status and enables or
 * disables dependent controls accordingly.
 */
export function PermissionsSettings() {
  const { t } = useTranslation()
  const [status, setStatus] = useState<AndroidPermissionsInfoResponse | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [projectionBusy, setProjectionBusy] = useState(false)

  const refresh = useCallback(async () => {
    try {
      const next = await api.platform.getAndroidPermissions()
      setStatus(next)
      setLoadError(null)
    } catch (e) {
      setLoadError(String(e))
    }
  }, [])

  useEffect(() => {
    void refresh()
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void refresh()
    }
    const onFocus = () => {
      void refresh()
    }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('focus', onFocus)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('focus', onFocus)
    }
  }, [refresh])

  const openSystemSettings = async (target: AndroidPermissionTarget) => {
    setActionError(null)
    try {
      await api.platform.openAndroidPermissionSettings({ target })
    } catch (e) {
      setActionError(String(e))
    }
  }

  const handleStartProjection = async () => {
    setActionError(null)
    setProjectionBusy(true)
    try {
      await api.platform.startMediaProjection()
      await refresh()
    } catch (e) {
      setActionError(String(e))
    } finally {
      setProjectionBusy(false)
    }
  }

  const handleStopProjection = async () => {
    setActionError(null)
    setProjectionBusy(true)
    try {
      await api.platform.stopMediaProjection()
      await refresh()
    } catch (e) {
      setActionError(String(e))
    } finally {
      setProjectionBusy(false)
    }
  }

  const supportsPromoted = (status?.api_level ?? 0) >= 36

  return (
    <SettingsPane>
      <SettingsHeader title={t('settings.permissions.title')} subtitle={t('settings.permissions.intro')} />

      {loadError && !status && (
        <Alert
          data-slot="permissions-load-error"
          tone="danger"
          shouldAnnounce
          heading={t('settings.permissions.loadError')}
          actions={
            <Button size="sm" variant="secondary" onPress={() => void refresh()}>
              {t('common.retry')}
            </Button>
          }
        >
          {loadError}
        </Alert>
      )}

      {actionError && (
        <Alert data-slot="permissions-action-error" tone="danger" shouldAnnounce>
          {actionError}
        </Alert>
      )}

      {!status && !loadError && <SettingsSkeleton />}

      {status && (
        <>
          <SettingsGroup
            heading={t('settings.permissions.phoneUseGroup')}
            description={t('settings.permissions.phoneUseGroupHint')}
            headingLevel={3}
          >
            <SettingsRow
              label={t('settings.permissions.accessibility.label')}
              description={t('settings.permissions.accessibility.description')}
            >
              <div className="m-permissions__control">
                <Badge
                  size="sm"
                  tone={status.accessibility_enabled ? 'success' : 'neutral'}
                  hasDot={status.accessibility_enabled}
                >
                  {status.accessibility_enabled
                    ? t('settings.permissions.status.granted')
                    : t('settings.permissions.status.notGranted')}
                </Badge>
                <Button size="sm" variant="secondary" onPress={() => void openSystemSettings('accessibility')}>
                  {status.accessibility_enabled
                    ? t('settings.permissions.action.manageInSystem')
                    : t('settings.permissions.action.openSettings')}
                </Button>
              </div>
            </SettingsRow>

            <SettingsRow
              label={t('settings.permissions.mediaProjection.label')}
              description={
                !status.accessibility_enabled && !status.media_projection_active
                  ? t('settings.permissions.mediaProjection.requiresAccessibility')
                  : t('settings.permissions.mediaProjection.description')
              }
            >
              <div className="m-permissions__control">
                <Badge
                  size="sm"
                  tone={status.media_projection_active ? 'success' : 'neutral'}
                  hasDot={status.media_projection_active}
                >
                  {status.media_projection_active
                    ? t('settings.permissions.status.sessionActive')
                    : t('settings.permissions.status.notGranted')}
                </Badge>
                {status.media_projection_active ? (
                  <Button
                    size="sm"
                    variant="destructive"
                    isDisabled={projectionBusy}
                    onPress={() => void handleStopProjection()}
                  >
                    {t('settings.permissions.mediaProjection.stop')}
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    variant="secondary"
                    isDisabled={projectionBusy || !status.accessibility_enabled}
                    onPress={() => void handleStartProjection()}
                  >
                    {t('settings.permissions.mediaProjection.start')}
                  </Button>
                )}
              </div>
            </SettingsRow>
          </SettingsGroup>

          <SettingsGroup
            heading={t('settings.permissions.notificationsGroup')}
            description={t('settings.permissions.notificationsGroupHint')}
            headingLevel={3}
          >
            <SettingsRow
              label={t('settings.permissions.notifications.label')}
              description={t('settings.permissions.notifications.description')}
            >
              <div className="m-permissions__control">
                <Badge size="sm" tone={status.notifications_granted ? 'success' : 'neutral'}>
                  {status.notifications_granted
                    ? t('settings.permissions.status.granted')
                    : t('settings.permissions.status.notGranted')}
                </Badge>
                <Button size="sm" variant="secondary" onPress={() => void openSystemSettings('notifications')}>
                  {status.notifications_granted
                    ? t('settings.permissions.action.manageInSystem')
                    : t('settings.permissions.action.openSettings')}
                </Button>
              </div>
            </SettingsRow>

            <SettingsRow
              label={t('settings.permissions.liveUpdates.label')}
              description={
                !supportsPromoted
                  ? t('settings.permissions.liveUpdates.requiresAndroid16')
                  : !status.notifications_granted
                    ? t('settings.permissions.liveUpdates.requiresNotifications')
                    : t('settings.permissions.liveUpdates.description')
              }
            >
              <div className="m-permissions__control">
                <Badge
                  size="sm"
                  tone={supportsPromoted && status.promoted_notifications_granted ? 'success' : 'neutral'}
                >
                  {!supportsPromoted
                    ? t('settings.permissions.status.unavailable')
                    : status.promoted_notifications_granted
                      ? t('settings.permissions.status.granted')
                      : t('settings.permissions.status.notGranted')}
                </Badge>
                <Button
                  size="sm"
                  variant="secondary"
                  isDisabled={!supportsPromoted || !status.notifications_granted}
                  onPress={() => void openSystemSettings('promoted_notifications')}
                >
                  {status.promoted_notifications_granted
                    ? t('settings.permissions.action.manageInSystem')
                    : t('settings.permissions.action.openSettings')}
                </Button>
              </div>
            </SettingsRow>
          </SettingsGroup>

          <SettingsGroup
            heading={t('settings.permissions.mediaGroup')}
            description={t('settings.permissions.mediaGroupHint')}
            headingLevel={3}
          >
            <SettingsRow
              label={t('settings.permissions.microphone.label')}
              description={t('settings.permissions.microphone.description')}
            >
              <div className="m-permissions__control">
                <Badge size="sm" tone={status.microphone_granted ? 'success' : 'neutral'}>
                  {status.microphone_granted
                    ? t('settings.permissions.status.granted')
                    : t('settings.permissions.status.notGranted')}
                </Badge>
                <Button size="sm" variant="secondary" onPress={() => void openSystemSettings('app_details')}>
                  {t('settings.permissions.action.manageInSystem')}
                </Button>
              </div>
            </SettingsRow>

            <SettingsRow
              label={t('settings.permissions.camera.label')}
              description={t('settings.permissions.camera.description')}
            >
              <div className="m-permissions__control">
                <Badge size="sm" tone={status.camera_granted ? 'success' : 'neutral'}>
                  {status.camera_granted
                    ? t('settings.permissions.status.granted')
                    : t('settings.permissions.status.notGranted')}
                </Badge>
                <Button size="sm" variant="secondary" onPress={() => void openSystemSettings('app_details')}>
                  {t('settings.permissions.action.manageInSystem')}
                </Button>
              </div>
            </SettingsRow>
          </SettingsGroup>

          <SettingsGroup
            heading={t('settings.permissions.filesGroup')}
            description={t('settings.permissions.filesGroupHint')}
            headingLevel={3}
          >
            <div className="m-permissions__files">
              <AndroidFileAccess />
            </div>
          </SettingsGroup>

          <p data-slot="permissions-disclosure" className="m-permissions__disclosure">
            {t('settings.permissions.disclosureNote')}
          </p>
        </>
      )}
    </SettingsPane>
  )
}
