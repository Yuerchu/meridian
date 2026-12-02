import './remote-agent-settings.css'
import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { open as openExternal } from '@tauri-apps/plugin-shell'
import { Alert } from '@/components/yuerchu-ui/components/alert/alert'
import { Button } from '@/components/yuerchu-ui/components/button/button'
import { Spinner } from '@/components/yuerchu-ui/components/spinner/spinner'
import { SettingsGroup, SettingsRow } from '@/components/yuerchu-ui/components/settings-list/settings-list'
import { api } from '@/api'
import { can } from '@/lib/capabilities'
import { writeClipboard } from '@/lib/clipboard'
import type { RemoteAgentDescriptorInfoResponse, RemoteAuthStatusResponse } from '@/types'
import { SettingsHeader, SettingsPane, SettingsSkeleton } from './primitives'

function AdapterAuthCard({ descriptor }: { descriptor: RemoteAgentDescriptorInfoResponse }) {
  const { t } = useTranslation()
  const [status, setStatus] = useState<RemoteAuthStatusResponse | null>(null)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    try {
      const next = await api.remoteAgents.getAuthStatus({ adapter_kind: descriptor.id })
      setStatus(next)
      setError(null)
    } catch (err) {
      setError(String(err))
    }
  }, [descriptor.id])

  useEffect(() => {
    let cancelled = false
    api.remoteAgents
      .getAuthStatus({ adapter_kind: descriptor.id })
      .then((next) => {
        if (!cancelled) setStatus(next)
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(String(err))
      })
    return () => {
      cancelled = true
    }
  }, [descriptor.id])

  // Poll auth status while a Device Code login is waiting for browser approval.
  useEffect(() => {
    if (status?.state !== 'pending') return
    const intervalMs = Math.max(2000, (status.active_challenge?.interval ?? 3) * 1000)
    const timer = setInterval(() => {
      void refresh()
    }, intervalMs)
    return () => clearInterval(timer)
  }, [status?.state, status?.active_challenge?.interval, refresh])

  const startSignIn = useCallback(async () => {
    setBusy(true)
    setError(null)
    try {
      const challenge = await api.remoteAgents.startAuth({ adapter_kind: descriptor.id })
      await refresh()
      // Open the verification URL directly in the user's system browser.
      await openExternal(challenge.verification_uri_complete).catch(() => {})
    } catch (err) {
      setError(String(err))
    } finally {
      setBusy(false)
    }
  }, [descriptor.id, refresh])

  const cancelSignIn = useCallback(async () => {
    setBusy(true)
    setError(null)
    try {
      await api.remoteAgents.cancelAuth({ adapter_kind: descriptor.id })
      await refresh()
    } catch (err) {
      setError(String(err))
    } finally {
      setBusy(false)
    }
  }, [descriptor.id, refresh])

  const disconnect = useCallback(async () => {
    setBusy(true)
    setError(null)
    try {
      await api.remoteAgents.disconnectAuth({ adapter_kind: descriptor.id })
      await refresh()
    } catch (err) {
      setError(String(err))
    } finally {
      setBusy(false)
    }
  }, [descriptor.id, refresh])

  const copyCode = useCallback(async (code: string) => {
    try {
      await writeClipboard(code)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch (err) {
      setError(String(err))
    }
  }, [])

  const stateLabel = (() => {
    if (!status) return t('settings.remoteAgents.loading')
    switch (status.state) {
      case 'signed_in':
        return t('settings.remoteAgents.signedInAs', {
          name: status.account?.display_name ?? status.account?.account_id ?? descriptor.display_name,
        })
      case 'pending':
        return t('settings.remoteAgents.waitingApproval')
      case 'denied':
        return t('settings.remoteAgents.denied')
      case 'expired':
        return t('settings.remoteAgents.expired')
      case 'signed_out':
        return t('settings.remoteAgents.signedOut')
    }
  })()

  return (
    <SettingsGroup>
      <SettingsRow
        layout="stacked"
        label={descriptor.display_name}
        description={descriptor.base_url ? `${stateLabel} · ${descriptor.base_url}` : stateLabel}
      >
        <div className="m-remote-agent__actions">
          {status?.state === 'signed_in' ? (
            <Button
              variant="secondary"
              size="sm"
              onPress={() => void disconnect()}
              isDisabled={busy || !can.manageServers}
            >
              {t('settings.remoteAgents.disconnect')}
            </Button>
          ) : status?.state === 'pending' ? (
            <Button
              variant="secondary"
              size="sm"
              onPress={() => void cancelSignIn()}
              isDisabled={busy || !can.manageServers}
            >
              {t('common.cancel')}
            </Button>
          ) : (
            <Button
              variant="primary"
              size="sm"
              onPress={() => void startSignIn()}
              isDisabled={busy || !can.manageServers}
            >
              {t('settings.remoteAgents.signIn')}
            </Button>
          )}
        </div>

        {status?.state === 'pending' && status.active_challenge && (
          <div data-slot="remote-agent-challenge" className="m-remote-agent__challenge">
            <p className="m-remote-agent__note">{t('settings.remoteAgents.enterCodeHint')}</p>
            <div className="m-remote-agent__code-row">
              <p data-slot="remote-agent-user-code" className="m-remote-agent__user-code">
                {status.active_challenge.user_code}
              </p>
              <Button variant="secondary" size="sm" onPress={() => void copyCode(status.active_challenge!.user_code)}>
                {copied ? t('common.copied') : t('settings.remoteAgents.copyCode')}
              </Button>
              <Button
                variant="primary"
                size="sm"
                onPress={() => void openExternal(status.active_challenge!.verification_uri_complete)}
              >
                {t('settings.remoteAgents.openBrowser')}
              </Button>
            </div>
            <div className="m-remote-agent__status-line">
              <Spinner size="sm" />
              <span>{t('settings.remoteAgents.pollingHint')}</span>
            </div>
          </div>
        )}

        {status?.detail && (status.state === 'denied' || status.state === 'expired') && (
          <Alert tone="danger" shouldAnnounce>
            {status.detail}
          </Alert>
        )}

        {error && (
          <Alert tone="danger" shouldAnnounce>
            {error}
          </Alert>
        )}
      </SettingsRow>
    </SettingsGroup>
  )
}

export function RemoteAgentSettings() {
  const { t } = useTranslation()
  const [adapters, setAdapters] = useState<RemoteAgentDescriptorInfoResponse[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    api.remoteAgents
      .listAdapters()
      .then((list) => {
        if (!cancelled) setAdapters(list)
      })
      .catch((err: unknown) => {
        if (!cancelled) setLoadError(String(err))
      })
    return () => {
      cancelled = true
    }
  }, [])

  if (loadError) {
    return (
      <SettingsPane>
        <SettingsHeader title={t('settings.remoteAgents.title')} subtitle={t('settings.remoteAgents.subtitle')} />
        <Alert tone="danger" shouldAnnounce>
          {loadError}
        </Alert>
      </SettingsPane>
    )
  }

  if (!adapters) {
    return (
      <SettingsPane>
        <SettingsSkeleton rows={2} />
      </SettingsPane>
    )
  }

  return (
    <SettingsPane>
      <SettingsHeader title={t('settings.remoteAgents.title')} subtitle={t('settings.remoteAgents.subtitle')} />

      {adapters.length === 0 ? (
        <p className="m-remote-agent__note">{t('settings.remoteAgents.empty')}</p>
      ) : (
        adapters.map((descriptor) => <AdapterAuthCard key={descriptor.id} descriptor={descriptor} />)
      )}

      <p className="m-remote-agent__note">{t('settings.remoteAgents.workspaceToolsNote')}</p>
    </SettingsPane>
  )
}
