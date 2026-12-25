import './permissions-settings.css'
import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Alert } from '@/components/yuerchu-ui/components/alert/alert'
import { Badge } from '@/components/yuerchu-ui/components/badge/badge'
import { Button } from '@/components/yuerchu-ui/components/button/button'
import { Segment, SegmentedControl } from '@/components/yuerchu-ui/components/segmented-control/segmented-control'
import { SettingsGroup, SettingsRow } from '@/components/yuerchu-ui/components/settings-list/settings-list'
import { Switch } from '@/components/yuerchu-ui/components/switch/switch'
import { api } from '@/api'
import { useConfirm } from '@/hooks/use-confirm'
import type { AndroidPermissionsInfoResponse, AndroidPermissionTarget, PhoneUseBackend } from '@/types'
import { AndroidFileAccess } from './android-file-access'
import { SettingsHeader, SettingsPane, SettingsSkeleton } from './primitives'

/**
 * Unified Android permissions & consent disclosure panel.
 *
 * Single source of truth: every OS-managed or manager-owned permission links
 * directly to Android Settings / Shizuku / Root manager so the user grants or
 * revokes it at the authoritative boundary. Returning to Meridian re-queries
 * live status and enables or greys out dependent controls accordingly.
 */
export function PermissionsSettings() {
  const { t } = useTranslation()
  const { confirm, confirmDialog } = useConfirm()
  const [status, setStatus] = useState<AndroidPermissionsInfoResponse | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [projectionBusy, setProjectionBusy] = useState(false)
  const [shizukuBusy, setShizukuBusy] = useState(false)
  const [rootBusy, setRootBusy] = useState(false)
  const [configBusy, setConfigBusy] = useState(false)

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

  const handleRequestShizuku = async () => {
    setActionError(null)
    setShizukuBusy(true)
    try {
      await api.platform.startShizukuAuthorization()
      await refresh()
    } catch (e) {
      setActionError(String(e))
    } finally {
      setShizukuBusy(false)
    }
  }

  const handleProbeRoot = async () => {
    const ok = await confirm({
      heading: t('settings.permissions.root.confirmTitle'),
      description: t('settings.permissions.root.confirmMessage'),
      confirmLabel: t('settings.permissions.root.confirmAction'),
      tone: 'danger',
    })
    if (!ok) return
    setActionError(null)
    setRootBusy(true)
    try {
      await api.platform.testRootAccess()
      await refresh()
    } catch (e) {
      setActionError(String(e))
    } finally {
      setRootBusy(false)
    }
  }

  const handleBackendChange = async (nextBackend: PhoneUseBackend) => {
    if (!status) return
    setActionError(null)
    setConfigBusy(true)
    try {
      const updated = await api.platform.setPhoneUseConfig({
        backend: nextBackend,
        virtual_display_enabled:
          nextBackend === 'shizuku' || nextBackend === 'root' ? status.virtual_display_enabled : false,
      })
      setStatus(updated)
    } catch (e) {
      setActionError(String(e))
    } finally {
      setConfigBusy(false)
    }
  }

  const handleVirtualDisplayToggle = async (enabled: boolean) => {
    if (!status) return
    setActionError(null)
    setConfigBusy(true)
    try {
      const updated = await api.platform.setPhoneUseConfig({
        backend: status.phone_use_backend,
        virtual_display_enabled: enabled,
      })
      setStatus(updated)
    } catch (e) {
      setActionError(String(e))
    } finally {
      setConfigBusy(false)
    }
  }

  const supportsPromoted = (status?.api_level ?? 0) >= 36

  const shizukuBadge = status
    ? status.shizuku_granted
      ? {
          tone: 'success' as const,
          hasDot: true,
          label:
            status.shizuku_uid === 0
              ? t('settings.permissions.shizuku.grantedRoot')
              : t('settings.permissions.shizuku.grantedAdb'),
        }
      : status.shizuku_running
        ? { tone: 'warning' as const, hasDot: false, label: t('settings.permissions.status.notGranted') }
        : status.shizuku_installed
          ? { tone: 'neutral' as const, hasDot: false, label: t('settings.permissions.shizuku.notRunning') }
          : { tone: 'neutral' as const, hasDot: false, label: t('settings.permissions.shizuku.notInstalled') }
    : null

  const rootBadge = status
    ? status.root_granted === true
      ? { tone: 'success' as const, hasDot: true, label: t('settings.permissions.root.granted') }
      : status.root_granted === false
        ? { tone: 'neutral' as const, hasDot: false, label: t('settings.permissions.status.notGranted') }
        : { tone: 'neutral' as const, hasDot: false, label: t('settings.permissions.root.unprobed') }
    : null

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

            <SettingsRow
              label={t('settings.permissions.defaultAssistant.label')}
              description={t('settings.permissions.defaultAssistant.description')}
            >
              <div className="m-permissions__control">
                <Badge
                  size="sm"
                  tone={status.default_assistant_granted ? 'success' : 'neutral'}
                  hasDot={status.default_assistant_granted}
                >
                  {status.default_assistant_granted
                    ? t('settings.permissions.status.granted')
                    : t('settings.permissions.status.notGranted')}
                </Badge>
                <Button size="sm" variant="secondary" onPress={() => void openSystemSettings('default_assistant')}>
                  {status.default_assistant_granted
                    ? t('settings.permissions.action.manageInSystem')
                    : t('settings.permissions.action.openSettings')}
                </Button>
              </div>
            </SettingsRow>

            <SettingsRow
              layout="stacked"
              label={t('settings.permissions.backend.label')}
              description={t('settings.permissions.backend.description')}
            >
              <SegmentedControl
                aria-label={t('settings.permissions.backend.label')}
                size="sm"
                isDisabled={configBusy}
                selectedKey={status.phone_use_backend}
                onSelectionChange={(next) => {
                  if (next === 'accessibility' || next === 'shizuku' || next === 'root') {
                    void handleBackendChange(next)
                  }
                }}
              >
                <Segment id="accessibility">{t('settings.permissions.backend.accessibility')}</Segment>
                <Segment id="shizuku" isDisabled={!status.shizuku_granted}>
                  {t('settings.permissions.backend.shizuku')}
                </Segment>
                <Segment id="root" isDisabled={status.root_granted !== true}>
                  {t('settings.permissions.backend.root')}
                </Segment>
              </SegmentedControl>
            </SettingsRow>

            <SettingsRow
              label={t('settings.permissions.virtualDisplay.label')}
              description={
                (status.phone_use_backend === 'shizuku' && status.shizuku_granted) ||
                (status.phone_use_backend === 'root' && status.root_granted === true)
                  ? t('settings.permissions.virtualDisplay.description')
                  : t('settings.permissions.virtualDisplay.requiresShizuku')
              }
            >
              <Switch
                aria-label={t('settings.permissions.virtualDisplay.label')}
                isDisabled={
                  configBusy ||
                  !(
                    (status.phone_use_backend === 'shizuku' && status.shizuku_granted) ||
                    (status.phone_use_backend === 'root' && status.root_granted === true)
                  )
                }
                isSelected={status.virtual_display_enabled}
                onChange={(checked) => void handleVirtualDisplayToggle(checked)}
              />
            </SettingsRow>
          </SettingsGroup>

          <SettingsGroup
            heading={t('settings.permissions.privilegedGroup')}
            description={t('settings.permissions.privilegedGroupHint')}
            headingLevel={3}
          >
            <SettingsRow
              label={t('settings.permissions.shizuku.label')}
              description={t('settings.permissions.shizuku.description')}
            >
              <div className="m-permissions__control">
                {shizukuBadge && (
                  <Badge size="sm" tone={shizukuBadge.tone} hasDot={shizukuBadge.hasDot}>
                    {shizukuBadge.label}
                  </Badge>
                )}
                {status.shizuku_installed && !status.shizuku_granted ? (
                  <>
                    <Button
                      size="sm"
                      variant="secondary"
                      isDisabled={shizukuBusy}
                      onPress={() => void handleRequestShizuku()}
                    >
                      {t('settings.permissions.shizuku.request')}
                    </Button>
                    {!status.shizuku_running && (
                      <Button size="sm" variant="ghost" onPress={() => void openSystemSettings('shizuku_app')}>
                        {t('settings.permissions.shizuku.openApp')}
                      </Button>
                    )}
                  </>
                ) : status.shizuku_installed ? (
                  <Button size="sm" variant="secondary" onPress={() => void openSystemSettings('shizuku_app')}>
                    {t('settings.permissions.shizuku.manage')}
                  </Button>
                ) : (
                  <Button size="sm" variant="secondary" isDisabled>
                    {t('settings.permissions.shizuku.notInstalled')}
                  </Button>
                )}
              </div>
            </SettingsRow>

            <SettingsRow
              label={t('settings.permissions.root.label')}
              description={t('settings.permissions.root.description')}
            >
              <div className="m-permissions__control">
                {rootBadge && (
                  <Badge size="sm" tone={rootBadge.tone} hasDot={rootBadge.hasDot}>
                    {rootBadge.label}
                  </Badge>
                )}
                <Button size="sm" variant="secondary" isDisabled={rootBusy} onPress={() => void handleProbeRoot()}>
                  {status.root_granted === true
                    ? t('settings.permissions.root.recheck')
                    : t('settings.permissions.root.request')}
                </Button>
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
      {confirmDialog}
    </SettingsPane>
  )
}
