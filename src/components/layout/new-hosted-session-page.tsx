import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { open } from '@tauri-apps/plugin-dialog'
import { FolderOpen } from '@keyline-icons/react/two-tone'
import { Alert } from '@/components/yuerchu-ui/components/alert/alert'
import { Button } from '@/components/yuerchu-ui/components/button/button'
import { ListBoxItem } from '@/components/yuerchu-ui/components/listbox/listbox'
import { Select } from '@/components/yuerchu-ui/components/select/select'
import { TextField } from '@/components/yuerchu-ui/components/text-field/text-field'
import { api } from '@/api'
import { can } from '@/lib/capabilities'
import type { AcpAgentInfoResponse } from '@/types'
import { SessionFlowSurface } from './session-flow-surface'

export interface NewHostedSessionRequest {
  initialAgentId?: string | null
  initialFolder?: string | null
}

/**
 * Full-screen mobile page for starting a new hosted ACP session.
 *
 * Replaces the cramped inline sidebar drawer form on narrow viewports, keeping
 * the directory input, agent selector, and primary CTA comfortably above the
 * soft keyboard and safe area.
 */
export function NewHostedSessionPage({
  isOpen,
  onOpenChange,
  initialAgentId,
  initialFolder,
  onCreateHostedSession,
}: {
  isOpen: boolean
  onOpenChange: (open: boolean) => void
  initialAgentId?: string | null
  initialFolder?: string | null
  onCreateHostedSession: (cwd: string, agentId?: string | null) => Promise<string | null>
}) {
  const { t } = useTranslation()
  const [agents, setAgents] = useState<AcpAgentInfoResponse[]>([])
  const [agentId, setAgentId] = useState<string | null>(initialAgentId ?? null)
  const [path, setPath] = useState(initialFolder ?? '')
  const [starting, setStarting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!isOpen) return
    let cancelled = false
    setError(null)
    void api.acp
      .listAgents()
      .then((listed) => {
        if (cancelled) return
        const enabled = listed.filter((a) => a.enabled)
        setAgents(enabled)
        const def = enabled.find((a) => a.is_default) ?? enabled[0] ?? null
        setAgentId((current) => (current && enabled.some((a) => a.id === current) ? current : (def?.id ?? null)))
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [isOpen])

  const handleBrowse = useCallback(async () => {
    const selected = await open({ directory: true, multiple: false }).catch(() => null)
    if (typeof selected === 'string' && selected.trim()) setPath(selected)
  }, [])

  const submit = useCallback(async () => {
    const cwd = path.trim()
    if (!cwd || starting) return
    setStarting(true)
    setError(null)
    const failure = await onCreateHostedSession(cwd, agentId)
    setStarting(false)
    if (failure) {
      setError(failure)
      return
    }
    onOpenChange(false)
  }, [agentId, onCreateHostedSession, onOpenChange, path, starting])

  return (
    <SessionFlowSurface
      presentation="page"
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      title={t('sidebar.newHostedSession')}
      pageFooter={
        <>
          <Button variant="secondary" onPress={() => onOpenChange(false)} isDisabled={starting}>
            {t('common.cancel')}
          </Button>
          <Button
            variant="primary"
            aria-busy={starting}
            isPending={starting}
            isDisabled={!path.trim()}
            onPress={() => void submit()}
          >
            {starting ? t('sidebar.startingHostedSession') : t('sidebar.startHostedSession')}
          </Button>
        </>
      }
    >
      <div data-slot="hosted-session-page" className="m-session-flow-page__form">
        {agents.length > 1 && (
          <Select
            aria-label={t('sidebar.hostedSessionAgent')}
            selectedKey={agentId}
            onSelectionChange={(key) => {
              if (typeof key === 'string') setAgentId(key)
            }}
          >
            {agents.map((agent) => (
              <ListBoxItem key={agent.id} id={agent.id} textValue={agent.name}>
                {agent.name}
              </ListBoxItem>
            ))}
          </Select>
        )}

        <div className="m-remote-picker__folder-bar">
          <div className="m-remote-picker__folder-input">
            <TextField
              aria-label={t('sidebar.hostPath')}
              value={path}
              onChange={setPath}
              placeholder={t('sidebar.hostPathPlaceholder')}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return
                if (e.key === 'Enter') void submit()
              }}
            />
          </div>
          {can.browseForDirectory && (
            <Button icon={<FolderOpen />} variant="secondary" onPress={() => void handleBrowse()}>
              {t('sessionPicker.folder')}
            </Button>
          )}
        </div>

        {error && (
          <Alert tone="danger" shouldAnnounce>
            {error}
          </Alert>
        )}
      </div>
    </SessionFlowSurface>
  )
}
