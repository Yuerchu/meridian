import './acp-settings.css'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Plus } from '@keyline-icons/react/two-tone'
import { Button as RacButton } from 'react-aria-components'
import { Alert } from '@/components/yuerchu-ui/components/alert/alert'
import { Badge } from '@/components/yuerchu-ui/components/badge/badge'
import { Button } from '@/components/yuerchu-ui/components/button/button'
import { SettingsGroup, SettingsRow } from '@/components/yuerchu-ui/components/settings-list/settings-list'
import { Switch } from '@/components/yuerchu-ui/components/switch/switch'
import { TextArea } from '@/components/yuerchu-ui/components/text-area/text-area'
import { TextField } from '@/components/yuerchu-ui/components/text-field/text-field'
import { api } from '@/api'
import { AcpAuthDialog } from '@/components/acp/acp-auth-dialog'
import { HostedAgentGlyph } from '@/components/ui/agent-icon'
import type { AcpAgentInfoResponse, AcpCheckResponse } from '@/types'
import { SavedHint, SettingsHeader, SettingsPane, SettingsSkeleton } from './primitives'
import { useSettingsDirtyRegistration } from './dirty-guard'

interface AgentDraft {
  id: string | null
  name: string
  command: string
  argsText: string
  envText: string
  enabled: boolean
  isDefault: boolean
}

function parseArgs(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
}

function formatEnv(env: Record<string, string>): string {
  return Object.entries(env)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join('\n')
}

function parseEnv(text: string): { ok: true; value: Record<string, string> } | { ok: false; error: string } {
  const out: Record<string, string> = {}
  const lines = text.split('\n')
  for (const raw of lines) {
    const trimmed = raw.trim()
    if (!trimmed) continue
    const eq = trimmed.indexOf('=')
    if (eq <= 0) {
      return { ok: false, error: `Invalid environment entry "${trimmed}" (expected KEY=VALUE)` }
    }
    const key = trimmed.slice(0, eq).trim()
    const value = trimmed.slice(eq + 1)
    if (key.toUpperCase().startsWith('MERIDIAN_')) {
      return { ok: false, error: `Environment variable "${key}" is reserved by Meridian` }
    }
    out[key] = value
  }
  return { ok: true, value: out }
}

function draftFromAgent(agent: AcpAgentInfoResponse): AgentDraft {
  return {
    id: agent.id,
    name: agent.name,
    command: agent.command,
    argsText: agent.args.join('\n'),
    envText: formatEnv(agent.env),
    enabled: agent.enabled,
    isDefault: agent.is_default,
  }
}

function emptyDraft(): AgentDraft {
  return {
    id: null,
    name: '',
    command: '',
    argsText: '',
    envText: '',
    enabled: true,
    isDefault: false,
  }
}

export function AcpSettings() {
  const { t } = useTranslation()
  const [agents, setAgents] = useState<AcpAgentInfoResponse[] | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [draft, setDraft] = useState<AgentDraft | null>(null)
  const [saved, setSaved] = useState(false)
  const [saving, setSaving] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [checking, setChecking] = useState(false)
  const [check, setCheck] = useState<AcpCheckResponse | null>(null)
  const [authDialogOpen, setAuthDialogOpen] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const attempt = useRef(0)

  const loadAgents = useCallback(async (preferId?: string | null) => {
    setLoadError(null)
    try {
      const listed = await api.acp.listAgents()
      setAgents(listed)
      const target =
        (preferId ? listed.find((a) => a.id === preferId) : undefined) ??
        listed.find((a) => a.is_default) ??
        listed[0] ??
        null
      if (target) {
        setSelectedId(target.id)
        setDraft(draftFromAgent(target))
      } else {
        setSelectedId(null)
        setDraft(emptyDraft())
      }
    } catch (reason) {
      setLoadError(String(reason))
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    api.acp
      .listAgents()
      .then((listed) => {
        if (cancelled) return
        setAgents(listed)
        const target = listed.find((a) => a.is_default) ?? listed[0] ?? null
        if (target) {
          setSelectedId(target.id)
          setDraft(draftFromAgent(target))
        } else {
          setSelectedId(null)
          setDraft(emptyDraft())
        }
      })
      .catch((reason: unknown) => {
        if (!cancelled) setLoadError(String(reason))
      })
    return () => {
      cancelled = true
    }
  }, [loadAttempt])

  const selectedAgent = useMemo(
    () => (agents && selectedId ? (agents.find((a) => a.id === selectedId) ?? null) : null),
    [agents, selectedId],
  )

  const dirty = useMemo(() => {
    if (!draft) return false
    if (!selectedAgent) {
      return Boolean(draft.name.trim() || draft.command.trim() || draft.argsText.trim() || draft.envText.trim())
    }
    return (
      draft.name.trim() !== selectedAgent.name ||
      draft.command.trim() !== selectedAgent.command ||
      parseArgs(draft.argsText).join('\n') !== selectedAgent.args.join('\n') ||
      draft.envText.trim() !== formatEnv(selectedAgent.env).trim() ||
      draft.enabled !== selectedAgent.enabled ||
      draft.isDefault !== selectedAgent.is_default
    )
  }, [draft, selectedAgent])

  useSettingsDirtyRegistration('acp', 'acp-agents', dirty)

  const selectAgent = useCallback((agent: AcpAgentInfoResponse) => {
    attempt.current += 1
    setChecking(false)
    setCheck(null)
    setSaveError(null)
    setSelectedId(agent.id)
    setDraft(draftFromAgent(agent))
  }, [])

  const startNewAgent = useCallback(() => {
    attempt.current += 1
    setChecking(false)
    setCheck(null)
    setSaveError(null)
    setSelectedId(null)
    setDraft(emptyDraft())
  }, [])

  const save = useCallback(async () => {
    if (!draft) return
    setSaveError(null)
    const parsedEnv = parseEnv(draft.envText)
    if (!parsedEnv.ok) {
      setSaveError(parsedEnv.error)
      return
    }
    setSaving(true)
    try {
      const savedAgent = draft.id
        ? await api.acp.updateAgent({
            id: draft.id,
            name: draft.name.trim(),
            command: draft.command.trim(),
            args: parseArgs(draft.argsText),
            env: parsedEnv.value,
            enabled: draft.enabled,
            is_default: draft.isDefault,
          })
        : await api.acp.createAgent({
            name: draft.name.trim(),
            command: draft.command.trim(),
            args: parseArgs(draft.argsText),
            env: parsedEnv.value,
            registry_id: null,
            enabled: draft.enabled,
            is_default: draft.isDefault,
          })
      attempt.current += 1
      setChecking(false)
      setCheck(null)
      await loadAgents(savedAgent.id)
      setSaved(true)
      setTimeout(() => setSaved(false), 2000)
    } catch (reason) {
      setSaveError(String(reason))
    } finally {
      setSaving(false)
    }
  }, [draft, loadAgents])

  const remove = useCallback(async () => {
    if (!selectedAgent || selectedAgent.builtin_kind !== null) return
    setSaveError(null)
    setDeleting(true)
    try {
      await api.acp.deleteAgent({ id: selectedAgent.id })
      attempt.current += 1
      setChecking(false)
      setCheck(null)
      await loadAgents(null)
    } catch (reason) {
      setSaveError(String(reason))
    } finally {
      setDeleting(false)
    }
  }, [loadAgents, selectedAgent])

  const runCheck = useCallback(async (): Promise<AcpCheckResponse | null> => {
    if (!selectedAgent) return null
    const mine = ++attempt.current
    setChecking(true)
    setCheck(null)
    try {
      const verdict = await api.acp.testAgent({ id: selectedAgent.id })
      if (attempt.current === mine) {
        setCheck(verdict)
        return verdict
      }
      return null
    } catch (err) {
      const failed: AcpCheckResponse = {
        ok: false,
        agent: null,
        protocol_version: null,
        load_session: false,
        resume_session: false,
        list_sessions: false,
        close_session: false,
        http_mcp: false,
        supports_logout: false,
        supports_terminal_auth: false,
        supports_auto_review: false,
        auth_methods: [],
        error: String(err),
      }
      if (attempt.current === mine) {
        setCheck(failed)
      }
      return null
    } finally {
      if (attempt.current === mine) setChecking(false)
    }
  }, [selectedAgent])

  const openAuth = useCallback(async () => {
    if (!selectedAgent) return
    const result = check?.ok ? check : await runCheck()
    if (result?.ok) {
      setAuthDialogOpen(true)
    }
  }, [check, runCheck, selectedAgent])

  if (!agents && loadError !== null) {
    return (
      <SettingsPane>
        <SettingsHeader title={t('settings.acp.title')} subtitle={t('settings.acp.subtitle')} />
        <Alert
          data-slot="acp-load-error"
          tone="danger"
          shouldAnnounce
          heading={t('settings.acp.loadError')}
          actions={
            <Button size="sm" variant="secondary" onPress={() => setLoadAttempt((n) => n + 1)}>
              {t('common.retry')}
            </Button>
          }
        >
          {loadError}
        </Alert>
      </SettingsPane>
    )
  }

  if (!agents || !draft) {
    return (
      <SettingsPane>
        <SettingsSkeleton rows={4} />
      </SettingsPane>
    )
  }

  return (
    <SettingsPane>
      <SettingsHeader
        title={t('settings.acp.title')}
        subtitle={t('settings.acp.subtitle')}
        actions={
          <div className="m-acp__actions">
            {saved ? <SavedHint /> : null}
            <Button size="sm" variant="secondary" icon={<Plus />} onPress={startNewAgent}>
              {t('settings.acp.addAgent')}
            </Button>
          </div>
        }
      />

      <div data-slot="acp-agent-list" className="m-acp__list">
        {agents.map((agent) => (
          <RacButton
            key={agent.id}
            data-slot="acp-agent-card"
            data-agent-id={agent.id}
            data-selected={selectedId === agent.id}
            className="m-acp__agent-card"
            onPress={() => selectAgent(agent)}
          >
            <div className="m-acp__agent-main">
              <HostedAgentGlyph size={20} builtinKind={agent.builtin_kind} />
              <div className="m-acp__agent-meta">
                <span className="m-acp__agent-name">
                  {agent.name}
                  {agent.is_default && (
                    <Badge size="sm" tone="accent">
                      {t('settings.acp.defaultBadge')}
                    </Badge>
                  )}
                  {agent.builtin_kind && (
                    <Badge size="sm" tone="neutral">
                      {t('settings.acp.builtinBadge')}
                    </Badge>
                  )}
                  {!agent.enabled && (
                    <Badge size="sm" tone="warning">
                      {t('settings.acp.disabledBadge')}
                    </Badge>
                  )}
                </span>
                <span className="m-acp__agent-cmd">{[agent.command, ...agent.args].join(' ')}</span>
              </div>
            </div>
          </RacButton>
        ))}
      </div>

      <SettingsGroup>
        <SettingsRow layout="stacked" label={t('settings.acp.name')}>
          <TextField
            name="acpAgentName"
            value={draft.name}
            onChange={(value) => setDraft({ ...draft, name: value })}
            placeholder={t('settings.acp.namePlaceholder')}
          />
        </SettingsRow>

        <SettingsRow layout="stacked" label={t('settings.acp.command')} description={t('settings.acp.commandHint')}>
          <TextField
            name="acpCommand"
            value={draft.command}
            onChange={(value) => setDraft({ ...draft, command: value })}
            placeholder="agy"
          />
        </SettingsRow>

        <SettingsRow layout="stacked" label={t('settings.acp.args')} description={t('settings.acp.argsHint')}>
          <TextArea
            name="acpArgs"
            rows={3}
            spellCheck="false"
            value={draft.argsText}
            onChange={(value) => setDraft({ ...draft, argsText: value })}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return
              if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) void save()
            }}
          />
        </SettingsRow>

        <SettingsRow layout="stacked" label={t('settings.acp.env')} description={t('settings.acp.envHint')}>
          <TextArea
            name="acpEnv"
            rows={2}
            spellCheck="false"
            value={draft.envText}
            onChange={(value) => setDraft({ ...draft, envText: value })}
            placeholder="KEY=VALUE"
          />
        </SettingsRow>

        <SettingsRow label={t('settings.acp.enabled')}>
          <Switch
            aria-label={t('settings.acp.enabled')}
            isSelected={draft.enabled}
            onChange={(enabled) => setDraft({ ...draft, enabled })}
          />
        </SettingsRow>

        <SettingsRow label={t('settings.acp.isDefault')}>
          <Switch
            aria-label={t('settings.acp.isDefault')}
            isSelected={draft.isDefault}
            onChange={(isDefault) => setDraft({ ...draft, isDefault })}
          />
        </SettingsRow>
      </SettingsGroup>

      {saveError && (
        <Alert data-slot="acp-save-error" tone="danger" shouldAnnounce>
          {saveError}
        </Alert>
      )}

      <div data-slot="acp-actions" className="m-acp__actions">
        <Button
          variant="primary"
          onPress={() => void save()}
          isDisabled={saving || !draft.name.trim() || !draft.command.trim()}
        >
          {t('common.save')}
        </Button>

        {selectedAgent && (
          <>
            <Button variant="secondary" onPress={() => void runCheck()} isDisabled={checking || dirty}>
              {checking ? t('settings.acp.checking') : t('settings.acp.check')}
            </Button>
            <Button variant="secondary" onPress={() => void openAuth()} isDisabled={checking || dirty}>
              {t('settings.acp.authAction')}
            </Button>
          </>
        )}

        {selectedAgent && selectedAgent.builtin_kind === null && (
          <Button variant="secondary" onPress={() => void remove()} isDisabled={deleting}>
            {t('common.delete')}
          </Button>
        )}

        {dirty && !checking && selectedAgent && (
          <p data-slot="acp-save-before-check" className="m-acp__note">
            {t('settings.acp.saveBeforeCheck')}
          </p>
        )}
      </div>

      {check && (
        <Alert data-slot="acp-check-result" tone={check.ok ? 'success' : 'danger'} shouldAnnounce>
          {check.ok ? (
            <>
              <p data-slot="acp-check-agent">
                {t('settings.acp.checkOk', { agent: check.agent ?? t('settings.acp.unnamedAgent') })}
              </p>
              <p data-slot="acp-check-protocol" className="m-acp__note">
                {t('settings.acp.protocolVersion', { version: check.protocol_version ?? '?' })}
              </p>
              <div className="m-acp__badges">
                {check.resume_session && (
                  <Badge size="sm" tone="neutral">
                    session/resume
                  </Badge>
                )}
                {check.load_session && (
                  <Badge size="sm" tone="neutral">
                    session/load
                  </Badge>
                )}
                {check.list_sessions && (
                  <Badge size="sm" tone="neutral">
                    session/list
                  </Badge>
                )}
                {check.close_session && (
                  <Badge size="sm" tone="neutral">
                    session/close
                  </Badge>
                )}
                {check.http_mcp && (
                  <Badge size="sm" tone="success">
                    MCP HTTP
                  </Badge>
                )}
                {check.supports_terminal_auth && (
                  <Badge size="sm" tone="accent">
                    Terminal Auth
                  </Badge>
                )}
                {check.supports_auto_review && (
                  <Badge size="sm" tone="success">
                    Auto Review
                  </Badge>
                )}
                {check.supports_logout && (
                  <Badge size="sm" tone="neutral">
                    Logout
                  </Badge>
                )}
              </div>
            </>
          ) : (
            <p data-slot="acp-check-error">{check.error}</p>
          )}
        </Alert>
      )}

      <p data-slot="acp-auth-note" className="m-acp__note">
        {t('settings.acp.authNote')}
      </p>

      {selectedAgent && check?.ok && (
        <AcpAuthDialog
          isOpen={authDialogOpen}
          onOpenChange={setAuthDialogOpen}
          agentId={selectedAgent.id}
          agentName={selectedAgent.name}
          command={selectedAgent.command}
          args={selectedAgent.args}
          methods={check.auth_methods}
          supportsLogout={check.supports_logout}
          onAuthenticated={() => {
            void runCheck()
          }}
        />
      )}
    </SettingsPane>
  )
}
