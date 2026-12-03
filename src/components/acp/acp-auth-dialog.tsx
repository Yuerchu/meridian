import './acp-auth-dialog.css'
import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Alert } from '@/components/yuerchu-ui/components/alert/alert'
import { Badge } from '@/components/yuerchu-ui/components/badge/badge'
import { Button } from '@/components/yuerchu-ui/components/button/button'
import { Dialog, DialogFooter } from '@/components/yuerchu-ui/components/dialog/dialog'
import { Spinner } from '@/components/yuerchu-ui/components/spinner/spinner'
import { api } from '@/api'
import { listen } from '@/lib/transport'
import type { AcpAuthRequiredEvent } from '@/lib/app-event'
import type { AcpAuthMethodInfoResponse } from '@/types'
import { AcpTerminalAuth } from './acp-terminal-auth'

export interface AcpAuthDialogProps {
  isOpen: boolean
  onOpenChange: (open: boolean) => void
  agentId: string
  agentName: string
  command: string
  args: string[]
  methods: AcpAuthMethodInfoResponse[]
  supportsLogout: boolean
  onAuthenticated?: () => void
}

/**
 * Protocol-compliant ACP v1 authentication dialog.
 *
 * - `method_type === 'agent'` invokes JSON-RPC `authenticate` via `startAuth`.
 * - `method_type === 'terminal'` launches the interactive PTY host.
 * - `logout` is offered only when the agent advertised `auth.logout`.
 */
export function AcpAuthDialog({
  isOpen,
  onOpenChange,
  agentId,
  agentName,
  command,
  args,
  methods,
  supportsLogout,
  onAuthenticated,
}: AcpAuthDialogProps) {
  const { t } = useTranslation()
  const [busyMethodId, setBusyMethodId] = useState<string | null>(null)
  const [activeTerminalMethod, setActiveTerminalMethod] = useState<AcpAuthMethodInfoResponse | null>(null)
  const [loggingOut, setLoggingOut] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  useEffect(() => {
    if (!isOpen) {
      setBusyMethodId(null)
      setActiveTerminalMethod(null)
      setLoggingOut(false)
      setError(null)
      setNotice(null)
    }
  }, [isOpen])

  const startAgentAuth = useCallback(
    async (method: AcpAuthMethodInfoResponse) => {
      setBusyMethodId(method.id)
      setError(null)
      setNotice(null)
      try {
        await api.acp.startAuth({ agent_id: agentId, method_id: method.id })
        setNotice(t('acp.auth.succeeded'))
        onAuthenticated?.()
        onOpenChange(false)
      } catch (err) {
        setError(String(err))
      } finally {
        setBusyMethodId(null)
      }
    },
    [agentId, onAuthenticated, onOpenChange, t],
  )

  const runLogout = useCallback(async () => {
    setLoggingOut(true)
    setError(null)
    setNotice(null)
    try {
      await api.acp.disconnectAuth({ agent_id: agentId })
      setNotice(t('acp.auth.loggedOut'))
    } catch (err) {
      setError(String(err))
    } finally {
      setLoggingOut(false)
    }
  }, [agentId, t])

  return (
    <Dialog
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      size={activeTerminalMethod ? 'lg' : 'md'}
      heading={t('acp.auth.title', { agent: agentName })}
      description={t('acp.auth.subtitle')}
    >
      <div data-slot="acp-auth-dialog" className="m-acp-auth">
        {activeTerminalMethod ? (
          <AcpTerminalAuth
            agentId={agentId}
            command={command}
            args={args}
            method={activeTerminalMethod}
            onSuccess={() => {
              onAuthenticated?.()
              onOpenChange(false)
            }}
            onCancel={() => setActiveTerminalMethod(null)}
          />
        ) : (
          <>
            {methods.length === 0 ? (
              <Alert tone="warning" shouldAnnounce>
                {t('acp.auth.noMethods')}
              </Alert>
            ) : (
              <div className="m-acp-auth__methods">
                {methods.map((method) => {
                  const busy = busyMethodId === method.id
                  return (
                    <div key={method.id} data-slot="acp-auth-method" className="m-acp-auth__method">
                      <div className="m-acp-auth__method-info">
                        <div className="m-acp-auth__method-head">
                          <span className="m-acp-auth__method-name">{method.name}</span>
                          <Badge size="sm" tone={method.method_type === 'terminal' ? 'accent' : 'neutral'}>
                            {method.method_type === 'terminal' ? t('acp.auth.typeTerminal') : t('acp.auth.typeAgent')}
                          </Badge>
                        </div>
                        {method.description && <p className="m-acp-auth__method-desc">{method.description}</p>}
                      </div>
                      <Button
                        size="sm"
                        variant="primary"
                        isDisabled={busyMethodId !== null || loggingOut}
                        onPress={() => {
                          if (method.method_type === 'terminal') {
                            setActiveTerminalMethod(method)
                          } else {
                            void startAgentAuth(method)
                          }
                        }}
                      >
                        {busy ? <Spinner size="sm" /> : t('acp.auth.signIn')}
                      </Button>
                    </div>
                  )
                })}
              </div>
            )}

            {notice && (
              <Alert tone="success" shouldAnnounce>
                {notice}
              </Alert>
            )}
            {error && (
              <Alert tone="danger" shouldAnnounce>
                {error}
              </Alert>
            )}

            <DialogFooter>
              <div className="m-acp-auth__footer">
                <div>
                  {supportsLogout && (
                    <Button
                      size="sm"
                      variant="secondary"
                      isDisabled={busyMethodId !== null || loggingOut}
                      onPress={() => void runLogout()}
                    >
                      {loggingOut ? <Spinner size="sm" /> : t('acp.auth.logout')}
                    </Button>
                  )}
                </div>
                <Button variant="secondary" onPress={() => onOpenChange(false)}>
                  {t('common.close')}
                </Button>
              </div>
            </DialogFooter>
          </>
        )}
      </div>
    </Dialog>
  )
}

interface PendingAuthPrompt {
  event: AcpAuthRequiredEvent
  command: string
  args: string[]
}

/**
 * Listens globally for ACP `-32000` (`Authentication required`) events and
 * prompts the user with the agent's advertised authentication methods.
 */
export function GlobalAcpAuthHost() {
  const [prompt, setPrompt] = useState<PendingAuthPrompt | null>(null)

  useEffect(() => {
    let unlisten: (() => void) | null = null
    let disposed = false

    void listen('acp-auth-required', ({ payload }) => {
      if (disposed) return
      void api.acp
        .listAgents()
        .then((agents) => {
          if (disposed) return
          const matched = agents.find((a) => a.id === payload.agent_id)
          setPrompt({
            event: payload,
            command: matched?.command ?? payload.agent_id,
            args: matched?.args ?? [],
          })
        })
        .catch(() => {
          if (disposed) return
          setPrompt({
            event: payload,
            command: payload.agent_id,
            args: [],
          })
        })
    })
      .then((fn) => {
        if (disposed) {
          fn()
        } else {
          unlisten = fn
        }
      })
      .catch(() => {})

    return () => {
      disposed = true
      unlisten?.()
    }
  }, [])

  if (!prompt) return null
  return (
    <AcpAuthDialog
      isOpen
      onOpenChange={(open) => {
        if (!open) setPrompt(null)
      }}
      agentId={prompt.event.agent_id}
      agentName={prompt.event.agent_name}
      command={prompt.command}
      args={prompt.args}
      methods={prompt.event.methods}
      supportsLogout={prompt.event.supports_logout}
    />
  )
}
