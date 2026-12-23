import './remote-session-picker.css'
import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { open as openDialog } from '@tauri-apps/plugin-dialog'
import { FolderOpen } from '@keyline-icons/react/two-tone'
import { Alert } from '@/components/yuerchu-ui/components/alert/alert'
import { Button } from '@/components/yuerchu-ui/components/button/button'
import { Dialog, DialogFooter } from '@/components/yuerchu-ui/components/dialog/dialog'
import { SearchField } from '@/components/yuerchu-ui/components/search-field/search-field'
import { Segment, SegmentedControl } from '@/components/yuerchu-ui/components/segmented-control/segmented-control'
import { Spinner } from '@/components/yuerchu-ui/components/spinner/spinner'
import { TextField } from '@/components/yuerchu-ui/components/text-field/text-field'
import { api } from '@/api'
import { can } from '@/lib/capabilities'
import { useHistoryLevel } from '@/hooks/use-history-level'
import { useRelativeTime } from '@/hooks/use-relative-time'
import type {
  RemoteAgentDescriptorInfoResponse,
  RemoteAgentSummaryResponse,
  RemoteAuthStatusResponse,
  RemoteSessionSummaryResponse,
} from '@/types'

type PickerMode = 'new' | 'mount'

export function RemoteSessionPicker({
  isOpen,
  onOpenChange,
  onOpenConversation,
  onOpenSettings,
}: {
  isOpen: boolean
  onOpenChange: (open: boolean) => void
  onOpenConversation: (conversationId: string) => void
  onOpenSettings?: () => void
}) {
  const { t } = useTranslation()
  const relative = useRelativeTime()

  useHistoryLevel(isOpen, () => onOpenChange(false))

  const [adapters, setAdapters] = useState<RemoteAgentDescriptorInfoResponse[]>([])
  const [adapterKind, setAdapterKind] = useState<string>('')
  const [authStatus, setAuthStatus] = useState<RemoteAuthStatusResponse | null>(null)
  const [mode, setMode] = useState<PickerMode>('new')
  const [cwd, setCwd] = useState('')
  const [query, setQuery] = useState('')
  const [agents, setAgents] = useState<RemoteAgentSummaryResponse[] | null>(null)
  const [sessions, setSessions] = useState<RemoteSessionSummaryResponse[] | null>(null)
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  // Load registered adapters when the dialog opens.
  useEffect(() => {
    if (!isOpen) return
    let cancelled = false
    setError(null)
    api.remoteAgents
      .listAdapters()
      .then((list) => {
        if (cancelled) return
        setAdapters(list)
        setAdapterKind((prev) => (prev && list.some((a) => a.id === prev) ? prev : (list[0]?.id ?? '')))
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(String(err))
      })
    return () => {
      cancelled = true
    }
  }, [isOpen])

  // Check auth status whenever the active adapter changes.
  useEffect(() => {
    if (!isOpen || !adapterKind) return
    let cancelled = false
    setAuthStatus(null)
    api.remoteAgents
      .getAuthStatus({ adapter_kind: adapterKind })
      .then((status) => {
        if (!cancelled) setAuthStatus(status)
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(String(err))
      })
    return () => {
      cancelled = true
    }
  }, [isOpen, adapterKind])

  // Fetch agents or existing sessions once signed in.
  useEffect(() => {
    if (!isOpen || !adapterKind || authStatus?.state !== 'signed_in') return
    let cancelled = false
    setError(null)
    if (mode === 'new') {
      setAgents(null)
      api.remoteAgents
        .listAgents({ adapter_kind: adapterKind, search: query.trim() || null, offset: 0, limit: 50 })
        .then((page) => {
          if (!cancelled) setAgents(page.items)
        })
        .catch((err: unknown) => {
          if (!cancelled) setError(String(err))
        })
    } else {
      setSessions(null)
      api.remoteAgents
        .listSessions({ adapter_kind: adapterKind, offset: 0, limit: 50 })
        .then((page) => {
          if (!cancelled) setSessions(page.items)
        })
        .catch((err: unknown) => {
          if (!cancelled) setError(String(err))
        })
    }
    return () => {
      cancelled = true
    }
  }, [isOpen, adapterKind, authStatus?.state, mode, query])

  const browseFolder = useCallback(async () => {
    const picked = await openDialog({ directory: true, multiple: false })
    if (typeof picked === 'string' && picked.trim()) {
      setCwd(picked)
    }
  }, [])

  const openWithAgent = useCallback(
    async (agent: RemoteAgentSummaryResponse) => {
      if (!adapterKind || !cwd.trim()) {
        setError(t('remotePicker.chooseFolderFirst'))
        return
      }
      setBusyKey(agent.id)
      setError(null)
      try {
        const opened = await api.remoteAgents.openSession({
          adapter_kind: adapterKind,
          cwd: cwd.trim(),
          remote_session_id: null,
          remote_agent_id: agent.id,
          title: null,
        })
        onOpenChange(false)
        onOpenConversation(opened.conversation_id)
      } catch (err) {
        setError(String(err))
      } finally {
        setBusyKey(null)
      }
    },
    [adapterKind, cwd, onOpenChange, onOpenConversation, t],
  )

  const mountExisting = useCallback(
    async (session: RemoteSessionSummaryResponse) => {
      if (!adapterKind || !cwd.trim()) {
        setError(t('remotePicker.chooseFolderFirst'))
        return
      }
      setBusyKey(session.remote_session_id)
      setError(null)
      try {
        const opened = await api.remoteAgents.openSession({
          adapter_kind: adapterKind,
          cwd: cwd.trim(),
          remote_session_id: session.remote_session_id,
          remote_agent_id: null,
          title: null,
        })
        onOpenChange(false)
        onOpenConversation(opened.conversation_id)
      } catch (err) {
        setError(String(err))
      } finally {
        setBusyKey(null)
      }
    },
    [adapterKind, cwd, onOpenChange, onOpenConversation, t],
  )

  const signedIn = authStatus?.state === 'signed_in'

  return (
    <Dialog
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      size="lg"
      heading={t('remotePicker.heading')}
      description={t('remotePicker.hint')}
    >
      <div data-slot="remote-session-picker" className="m-remote-picker">
        {adapters.length > 1 && (
          <SegmentedControl
            aria-label={t('remotePicker.adapterLabel')}
            size="sm"
            selectedKey={adapterKind}
            onSelectionChange={(key) => setAdapterKind(String(key))}
          >
            {adapters.map((adapter) => (
              <Segment key={adapter.id} id={adapter.id}>
                {adapter.display_name}
              </Segment>
            ))}
          </SegmentedControl>
        )}

        {authStatus && !signedIn ? (
          <Alert tone="warning" shouldAnnounce>
            <p>{t('remotePicker.signInRequired')}</p>
            {onOpenSettings && (
              <Button
                variant="primary"
                size="sm"
                onPress={() => {
                  onOpenChange(false)
                  onOpenSettings()
                }}
              >
                {t('remotePicker.openSettings')}
              </Button>
            )}
          </Alert>
        ) : (
          <>
            <div className="m-remote-picker__folder-bar">
              <div className="m-remote-picker__folder-input">
                <TextField
                  aria-label={t('remotePicker.workspaceFolder')}
                  value={cwd}
                  onChange={setCwd}
                  placeholder={t('remotePicker.workspaceFolderPlaceholder')}
                />
              </div>
              {can.browseForDirectory && (
                <Button icon={<FolderOpen />} variant="secondary" onPress={() => void browseFolder()}>
                  {t('sessionPicker.folder')}
                </Button>
              )}
            </div>

            <div className="m-remote-picker__controls">
              <SegmentedControl
                aria-label={t('remotePicker.modeLabel')}
                size="sm"
                selectedKey={mode}
                onSelectionChange={(key) => setMode(key === 'mount' ? 'mount' : 'new')}
              >
                <Segment id="new">{t('remotePicker.modeNew')}</Segment>
                <Segment id="mount">{t('remotePicker.modeMount')}</Segment>
              </SegmentedControl>

              {mode === 'new' && (
                <SearchField
                  aria-label={t('remotePicker.searchAgents')}
                  value={query}
                  onChange={setQuery}
                  placeholder={t('remotePicker.searchAgents')}
                />
              )}
            </div>

            {error && (
              <Alert tone="danger" shouldAnnounce>
                {error}
              </Alert>
            )}

            <div className="m-remote-picker__list" role="status" aria-live="polite">
              {!authStatus || (mode === 'new' ? agents === null : sessions === null) ? (
                <div className="m-remote-picker__loading">
                  <Spinner />
                  <span>{t('remotePicker.loading')}</span>
                </div>
              ) : mode === 'new' ? (
                agents && agents.length > 0 ? (
                  <ul className="m-remote-picker__rows" aria-label={t('remotePicker.agentsListLabel')}>
                    {agents.map((agent) => (
                      <li key={agent.id} className="m-remote-picker__row">
                        <div className="m-remote-picker__meta">
                          <p className="m-remote-picker__title">{agent.name}</p>
                          {(agent.description || agent.model_name) && (
                            <p className="m-remote-picker__sub">
                              {[agent.model_name, agent.description].filter(Boolean).join(' · ')}
                            </p>
                          )}
                        </div>
                        <Button
                          variant="primary"
                          size="sm"
                          isDisabled={busyKey !== null || !cwd.trim()}
                          onPress={() => void openWithAgent(agent)}
                        >
                          {busyKey === agent.id ? t('remotePicker.opening') : t('remotePicker.start')}
                        </Button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="m-remote-picker__empty">{t('remotePicker.noAgents')}</p>
                )
              ) : sessions && sessions.length > 0 ? (
                <ul className="m-remote-picker__rows" aria-label={t('remotePicker.sessionsListLabel')}>
                  {sessions.map((session) => (
                    <li key={session.remote_session_id} className="m-remote-picker__row">
                      <div className="m-remote-picker__meta">
                        <p className="m-remote-picker__title">{session.title}</p>
                        <p className="m-remote-picker__sub">
                          {[
                            session.remote_agent_name,
                            session.updated_at_ms > 0 ? relative(session.updated_at_ms) : null,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </p>
                      </div>
                      <Button
                        variant="secondary"
                        size="sm"
                        isDisabled={busyKey !== null || !cwd.trim()}
                        onPress={() => void mountExisting(session)}
                      >
                        {busyKey === session.remote_session_id ? t('remotePicker.opening') : t('remotePicker.mount')}
                      </Button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="m-remote-picker__empty">{t('remotePicker.noSessions')}</p>
              )}
            </div>
          </>
        )}
      </div>
      <DialogFooter>
        <Button variant="secondary" slot="close">
          {t('common.close')}
        </Button>
      </DialogFooter>
    </Dialog>
  )
}
