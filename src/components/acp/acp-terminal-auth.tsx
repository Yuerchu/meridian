import '@xterm/xterm/css/xterm.css'
import './acp-terminal-auth.css'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { Alert } from '@/components/yuerchu-ui/components/alert/alert'
import { Button } from '@/components/yuerchu-ui/components/button/button'
import { Checkbox } from '@/components/yuerchu-ui/components/checkbox/checkbox'
import { api } from '@/api'
import { listen } from '@/lib/transport'
import type { AcpAuthMethodInfoResponse } from '@/types'

interface AcpTerminalAuthProps {
  agentId: string
  command: string
  args: string[]
  method: AcpAuthMethodInfoResponse
  onSuccess: () => void
  onCancel: () => void
}

type TerminalState = 'preview' | 'running' | 'succeeded' | 'failed'

/**
 * Interactive PTY login host for ACP v1 `type: "terminal"` authentication.
 *
 * Follows ACP v1 Terminal Auth Launch Safety:
 * - Shows exact executable, arguments, and environment overrides before launch.
 * - Requires explicit user acknowledgement when the agent requests sensitive
 *   environment keys (`PATH`, `LD_*`, `DYLD_*`, proxy/TLS overrides, etc.).
 * - Streams raw PTY bytes directly into xterm and treats exit code 0 as success.
 */
export function AcpTerminalAuth({ agentId, command, args, method, onSuccess, onCancel }: AcpTerminalAuthProps) {
  const { t } = useTranslation()
  const [state, setState] = useState<TerminalState>('preview')
  const [confirmSensitive, setConfirmSensitive] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const termRef = useRef<Terminal | null>(null)
  const fitRef = useRef<FitAddon | null>(null)
  const sessionIdRef = useRef<string | null>(null)

  const hasSensitiveEnv = method.sensitive_env_keys.length > 0
  const combinedArgs = [...args, ...method.args]
  const envKeys = Object.keys(method.env)

  const stopSession = useCallback(() => {
    const active = sessionIdRef.current
    sessionIdRef.current = null
    if (active) {
      void api.acp.stopTerminalAuth({ auth_session_id: active }).catch(() => {})
    }
  }, [])

  // Clean up terminal and PTY process on unmount.
  useEffect(() => {
    return () => {
      stopSession()
      termRef.current?.dispose()
      termRef.current = null
      fitRef.current = null
    }
  }, [stopSession])

  // Subscribe to backend PTY output & exit events while running.
  useEffect(() => {
    let unlisten: (() => void) | null = null
    let disposed = false

    void listen('acp-terminal-auth', ({ payload }) => {
      if (disposed || !sessionIdRef.current || payload.auth_session_id !== sessionIdRef.current) {
        return
      }
      if (payload.kind === 'output') {
        termRef.current?.write(payload.data)
      } else if (payload.kind === 'exited') {
        sessionIdRef.current = null
        if (payload.success) {
          setState('succeeded')
          onSuccess()
        } else {
          setState('failed')
          setError(payload.error ?? t('acp.auth.terminalFailed', { code: payload.exit_code ?? '?' }))
        }
      }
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
  }, [onSuccess, t])

  const launch = useCallback(async () => {
    setError(null)
    setState('running')

    // Defer one tick so the viewport container is mounted before xterm opens.
    await new Promise((resolve) => setTimeout(resolve, 0))
    const host = containerRef.current
    if (!host) return

    termRef.current?.dispose()
    const term = new Terminal({
      cursorBlink: true,
      fontSize: 12,
      fontFamily: 'var(--font-mono, monospace)',
      convertEol: false,
      theme: {
        background: '#111317',
        foreground: '#e5e7eb',
      },
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(host)
    fit.fit()
    term.focus()
    termRef.current = term
    fitRef.current = fit

    const cols = Math.max(20, term.cols || 100)
    const rows = Math.max(10, term.rows || 28)

    term.onData((data) => {
      const id = sessionIdRef.current
      if (id) {
        void api.acp.sendTerminalInput({ auth_session_id: id, data }).catch(() => {})
      }
    })

    try {
      const started = await api.acp.startTerminalAuth({
        agent_id: agentId,
        method_id: method.id,
        confirm_sensitive_env: confirmSensitive,
        cols,
        rows,
      })
      sessionIdRef.current = started.auth_session_id
    } catch (err) {
      setState('failed')
      setError(String(err))
    }
  }, [agentId, confirmSensitive, method.id])

  // Keep PTY size synchronized with viewport resizes.
  useEffect(() => {
    if (state !== 'running') return
    const host = containerRef.current
    if (!host || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      const fit = fitRef.current
      const term = termRef.current
      const id = sessionIdRef.current
      if (!fit || !term || !id) return
      fit.fit()
      void api.acp.setTerminalSize({ auth_session_id: id, cols: term.cols, rows: term.rows }).catch(() => {})
    })
    observer.observe(host)
    return () => observer.disconnect()
  }, [state])

  return (
    <div data-slot="acp-terminal-auth" className="m-acp-term">
      {state === 'preview' && (
        <>
          <div className="m-acp-term__preview">
            <p className="m-acp-term__cmd">
              {command} {combinedArgs.join(' ')}
            </p>
            {envKeys.length > 0 && (
              <p className="m-acp-term__env">{t('acp.auth.terminalEnvKeys', { keys: envKeys.join(', ') })}</p>
            )}
          </div>

          {hasSensitiveEnv && (
            <Alert tone="warning" heading={t('acp.auth.sensitiveEnvHeading')} shouldAnnounce>
              <p>{t('acp.auth.sensitiveEnvBody', { keys: method.sensitive_env_keys.join(', ') })}</p>
              <Checkbox isSelected={confirmSensitive} onChange={setConfirmSensitive}>
                {t('acp.auth.sensitiveEnvConfirm')}
              </Checkbox>
            </Alert>
          )}

          <div className="m-acp-term__actions">
            <Button variant="secondary" onPress={onCancel}>
              {t('common.cancel')}
            </Button>
            <Button variant="primary" isDisabled={hasSensitiveEnv && !confirmSensitive} onPress={() => void launch()}>
              {t('acp.auth.launchTerminal')}
            </Button>
          </div>
        </>
      )}

      {state !== 'preview' && (
        <>
          <div ref={containerRef} data-slot="acp-terminal-viewport" className="m-acp-term__viewport" />

          {state === 'succeeded' && (
            <Alert tone="success" shouldAnnounce>
              {t('acp.auth.terminalSucceeded')}
            </Alert>
          )}

          {error && (
            <Alert tone="danger" shouldAnnounce>
              {error}
            </Alert>
          )}

          <div className="m-acp-term__actions">
            {state === 'running' && (
              <Button
                variant="secondary"
                onPress={() => {
                  stopSession()
                  onCancel()
                }}
              >
                {t('acp.auth.stopTerminal')}
              </Button>
            )}
            {state === 'failed' && (
              <>
                <Button variant="secondary" onPress={onCancel}>
                  {t('common.close')}
                </Button>
                <Button variant="primary" onPress={() => void launch()}>
                  {t('common.retry')}
                </Button>
              </>
            )}
          </div>
        </>
      )}
    </div>
  )
}
