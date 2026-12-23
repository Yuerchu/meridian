import './board-review-settings.css'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { api } from '@/api'
import { Alert } from '@/components/yuerchu-ui/components/alert/alert'
import { Badge } from '@/components/yuerchu-ui/components/badge/badge'
import { Button } from '@/components/yuerchu-ui/components/button/button'
import { ListBoxItem } from '@/components/yuerchu-ui/components/listbox/listbox'
import { Select } from '@/components/yuerchu-ui/components/select/select'
import { Switch } from '@/components/yuerchu-ui/components/switch/switch'
import { TextField } from '@/components/yuerchu-ui/components/text-field/text-field'
import { ProviderModelPicker } from '@/components/settings/provider-model-picker'
import { useConversationStore } from '@/stores/conversation-store'
import type {
  AcpAgentInfoResponse,
  BoardAgentKind,
  BoardReviewConfigInfoResponse,
  ProviderInfoResponse,
  ProviderModelInfoResponse,
} from '@/types'

const GLOBAL_SCOPE = '__global__'
const INHERIT_RUNNER = '__inherit__'
const DEFAULT_ACP = '__default__'

type RunnerChoice = BoardAgentKind | typeof INHERIT_RUNNER

function isIncompleteNativePair(kind: RunnerChoice, providerId: string, model: string): boolean {
  return kind === 'native' && (providerId !== '') !== (model.trim() !== '')
}

function useProviderModels(providerId: string): ProviderModelInfoResponse[] {
  const [models, setModels] = useState<ProviderModelInfoResponse[]>([])

  useEffect(() => {
    if (!providerId) {
      setModels([])
      return
    }
    let cancelled = false
    api.providers
      .listModels({ provider_id: providerId, fetch_policy: 'cache_first' })
      .then((list) => {
        if (!cancelled) setModels(list)
      })
      .catch(() => {
        // eslint-disable-next-line meridian-ui/no-default-on-load-failure -- model list feeds the picker only; the saved pair is form state
        if (!cancelled) setModels([])
      })
    return () => {
      cancelled = true
    }
  }, [providerId])

  return models
}

export function BoardReviewSettings({ onClose, onError }: { onClose: () => void; onError: (error: string) => void }) {
  const { t } = useTranslation()
  const projects = useConversationStore((s) => s.projects)
  const [scope, setScope] = useState<string>(GLOBAL_SCOPE)
  const [agents, setAgents] = useState<AcpAgentInfoResponse[]>([])
  const [agentsError, setAgentsError] = useState<string | null>(null)
  const [providers, setProviders] = useState<ProviderInfoResponse[]>([])
  const [providersError, setProvidersError] = useState<string | null>(null)
  const [configError, setConfigError] = useState<string | null>(null)
  const [loaded, setLoaded] = useState<BoardReviewConfigInfoResponse | null>(null)

  const [pairKind, setPairKind] = useState<RunnerChoice>('native')
  const [pairAcpId, setPairAcpId] = useState<string>(DEFAULT_ACP)
  const [pairProviderId, setPairProviderId] = useState('')
  const [pairModel, setPairModel] = useState('')

  const [finalKind, setFinalKind] = useState<RunnerChoice>('native')
  const [finalAcpId, setFinalAcpId] = useState<string>(DEFAULT_ACP)
  const [finalProviderId, setFinalProviderId] = useState('')
  const [finalModel, setFinalModel] = useState('')

  const [larkEnabled, setLarkEnabled] = useState(false)
  const [larkReceiveId, setLarkReceiveId] = useState('')
  const [larkDelaySecs, setLarkDelaySecs] = useState('180')

  const [saving, setSaving] = useState(false)
  const [savedNotice, setSavedNotice] = useState(false)

  const projectId = scope === GLOBAL_SCOPE ? null : scope
  const pairModels = useProviderModels(pairKind === 'native' ? pairProviderId : '')
  const finalModels = useProviderModels(finalKind === 'native' ? finalProviderId : '')

  useEffect(() => {
    let cancelled = false
    api.acp.listAgents().then(
      (list) => {
        if (!cancelled) {
          setAgents(list)
          setAgentsError(null)
        }
      },
      (err) => {
        if (!cancelled) {
          const message = t('board.review.error', { error: String(err) })
          setAgentsError(message)
          onError(message)
        }
      },
    )
    api.providers.list().then(
      (list) => {
        if (!cancelled) {
          setProviders(list)
          setProvidersError(null)
        }
      },
      (err) => {
        if (!cancelled) {
          const message = t('board.review.error', { error: String(err) })
          setProvidersError(message)
          onError(message)
        }
      },
    )
    return () => {
      cancelled = true
    }
  }, [onError, t])

  useEffect(() => {
    let cancelled = false
    setSavedNotice(false)
    setConfigError(null)
    api.board.getReviewConfig({ project_id: projectId }).then(
      (cfg) => {
        if (cancelled) return
        setLoaded(cfg)
        setConfigError(null)
        const own = cfg.own
        if (projectId === null) {
          setPairKind(own?.pair_agent_kind ?? cfg.pair.agent_kind)
          setPairAcpId(own?.pair_acp_agent_id ?? cfg.pair.acp_agent_id ?? DEFAULT_ACP)
          setPairProviderId(own?.pair_provider_id ?? cfg.pair.provider_id ?? '')
          setPairModel(own?.pair_model ?? cfg.pair.model ?? '')
          setFinalKind(own?.final_agent_kind ?? cfg.final_gate.agent_kind)
          setFinalAcpId(own?.final_acp_agent_id ?? cfg.final_gate.acp_agent_id ?? DEFAULT_ACP)
          setFinalProviderId(own?.final_provider_id ?? cfg.final_gate.provider_id ?? '')
          setFinalModel(own?.final_model ?? cfg.final_gate.model ?? '')
        } else {
          setPairKind(own?.pair_agent_kind ?? INHERIT_RUNNER)
          setPairAcpId(own?.pair_acp_agent_id ?? DEFAULT_ACP)
          setPairProviderId(own?.pair_provider_id ?? '')
          setPairModel(own?.pair_model ?? '')
          setFinalKind(own?.final_agent_kind ?? INHERIT_RUNNER)
          setFinalAcpId(own?.final_acp_agent_id ?? DEFAULT_ACP)
          setFinalProviderId(own?.final_provider_id ?? '')
          setFinalModel(own?.final_model ?? '')
        }
        setLarkEnabled(own ? own.lark_notify_enabled : cfg.lark_notify_enabled)
        setLarkReceiveId(own?.lark_notify_receive_id ?? cfg.lark_notify_receive_id ?? '')
        setLarkDelaySecs(String(own ? own.lark_notify_after_secs : cfg.lark_notify_after_secs))
      },
      (err) => {
        if (!cancelled) {
          const message = t('board.review.error', { error: String(err) })
          setConfigError(message)
          onError(message)
        }
      },
    )
    return () => {
      cancelled = true
    }
  }, [projectId, onError, t])

  const loadFailed = agentsError !== null || providersError !== null || configError !== null
  const pairIncomplete = isIncompleteNativePair(pairKind, pairProviderId, pairModel)
  const finalIncomplete = isIncompleteNativePair(finalKind, finalProviderId, finalModel)

  const save = async () => {
    setSaving(true)
    setSavedNotice(false)
    try {
      const parsedDelay = Number.parseInt(larkDelaySecs, 10)
      const hasPairModel = pairKind === 'native' && pairProviderId !== '' && pairModel.trim() !== ''
      const hasFinalModel = finalKind === 'native' && finalProviderId !== '' && finalModel.trim() !== ''
      const next = await api.board.setReviewConfig({
        project_id: projectId,
        pair_agent_kind: pairKind === INHERIT_RUNNER ? null : pairKind,
        pair_acp_agent_id: pairKind === 'acp' && pairAcpId !== DEFAULT_ACP ? pairAcpId : null,
        pair_provider_id: hasPairModel ? pairProviderId : null,
        pair_model: hasPairModel ? pairModel.trim() : null,
        final_agent_kind: finalKind === INHERIT_RUNNER ? null : finalKind,
        final_acp_agent_id: finalKind === 'acp' && finalAcpId !== DEFAULT_ACP ? finalAcpId : null,
        final_provider_id: hasFinalModel ? finalProviderId : null,
        final_model: hasFinalModel ? finalModel.trim() : null,
        lark_notify_enabled: larkEnabled,
        lark_notify_receive_id: larkReceiveId.trim() === '' ? null : larkReceiveId.trim(),
        lark_notify_after_secs: Number.isFinite(parsedDelay) ? Math.max(0, parsedDelay) : 180,
      })
      setLoaded(next)
      setSavedNotice(true)
    } catch (err) {
      onError(t('board.review.error', { error: String(err) }))
    } finally {
      setSaving(false)
    }
  }

  const resetProject = async () => {
    if (projectId === null) return
    setSaving(true)
    setSavedNotice(false)
    try {
      await api.board.deleteReviewConfig({ project_id: projectId })
      const cfg = await api.board.getReviewConfig({ project_id: projectId })
      setLoaded(cfg)
      setPairKind(INHERIT_RUNNER)
      setPairAcpId(DEFAULT_ACP)
      setPairProviderId('')
      setPairModel('')
      setFinalKind(INHERIT_RUNNER)
      setFinalAcpId(DEFAULT_ACP)
      setFinalProviderId('')
      setFinalModel('')
      setLarkEnabled(cfg.lark_notify_enabled)
      setLarkReceiveId(cfg.lark_notify_receive_id ?? '')
      setLarkDelaySecs(String(cfg.lark_notify_after_secs))
      setSavedNotice(true)
    } catch (err) {
      onError(t('board.review.error', { error: String(err) }))
    } finally {
      setSaving(false)
    }
  }

  return (
    <section
      data-slot="board-review-settings"
      aria-label={t('board.review.settingsTitle')}
      className="m-board-review-settings"
    >
      <div className="m-board-review-settings__top">
        <div className="m-board-review-settings__title-group">
          <h2 className="m-board-review-settings__title">{t('board.review.settingsTitle')}</h2>
          {projectId !== null && loaded && (
            <Badge size="sm" tone={loaded.has_override ? 'accent' : 'neutral'}>
              {loaded.has_override ? t('board.review.scopeOverridden') : t('board.review.scopeInherited')}
            </Badge>
          )}
        </div>
        <div className="m-board-review-settings__scope">
          <Select
            size="sm"
            aria-label={t('board.review.scope')}
            selectedKey={scope}
            onSelectionChange={(key) => {
              if (key !== null) setScope(String(key))
            }}
          >
            <ListBoxItem id={GLOBAL_SCOPE}>{t('board.review.scopeGlobal')}</ListBoxItem>
            {projects.map((p) => (
              <ListBoxItem key={p.id} id={p.id}>
                {p.name}
              </ListBoxItem>
            ))}
          </Select>
          {projectId !== null && loaded?.has_override && (
            <Button size="sm" variant="ghost" isDisabled={saving} onPress={() => void resetProject()}>
              {t('board.review.resetToGlobal')}
            </Button>
          )}
          <Button size="sm" variant="ghost" onPress={onClose}>
            {t('board.review.close')}
          </Button>
        </div>
      </div>

      <div className="m-board-review-settings__grid">
        <div className="m-board-review-settings__group">
          <h3 className="m-board-review-settings__group-title">{t('board.review.pairHeading')}</h3>
          <Select
            size="sm"
            label={t('board.review.runnerKind')}
            selectedKey={pairKind}
            onSelectionChange={(key) => {
              if (key !== null) setPairKind(String(key) as RunnerChoice)
            }}
          >
            {projectId !== null && <ListBoxItem id={INHERIT_RUNNER}>{t('board.review.inheritGlobal')}</ListBoxItem>}
            <ListBoxItem id="native">{t('board.agent.native')}</ListBoxItem>
            <ListBoxItem id="acp">{t('board.agent.acp')}</ListBoxItem>
          </Select>
          {pairKind === 'acp' && (
            <Select
              size="sm"
              label={t('board.review.acpAgent')}
              selectedKey={pairAcpId}
              onSelectionChange={(key) => {
                if (key !== null) setPairAcpId(String(key))
              }}
            >
              <ListBoxItem id={DEFAULT_ACP}>{t('board.review.acpDefault')}</ListBoxItem>
              {agents.map((a) => (
                <ListBoxItem key={a.id} id={a.id}>
                  {a.name}
                </ListBoxItem>
              ))}
            </Select>
          )}
          {pairKind === 'native' && (
            <>
              <ProviderModelPicker
                size="sm"
                providers={providers}
                models={pairModels}
                providerId={pairProviderId}
                modelId={pairModel}
                onChange={(provider, model) => {
                  setPairProviderId(provider)
                  setPairModel(model)
                }}
                emptyProviderLabel={t('board.review.defaultAssistantModel')}
                isModelDisabledWithoutProvider
              />
              {pairIncomplete && (
                <Alert
                  data-slot="board-review-pair-incomplete"
                  tone="warning"
                  actions={
                    <Button
                      size="sm"
                      variant="ghost"
                      onPress={() => {
                        setPairProviderId('')
                        setPairModel('')
                      }}
                    >
                      {t('board.review.clearModelOverride')}
                    </Button>
                  }
                >
                  {t('board.review.incompleteModelPair')}
                </Alert>
              )}
            </>
          )}
        </div>

        <div className="m-board-review-settings__group">
          <h3 className="m-board-review-settings__group-title">{t('board.review.finalHeading')}</h3>
          <Select
            size="sm"
            label={t('board.review.runnerKind')}
            selectedKey={finalKind}
            onSelectionChange={(key) => {
              if (key !== null) setFinalKind(String(key) as RunnerChoice)
            }}
          >
            {projectId !== null && <ListBoxItem id={INHERIT_RUNNER}>{t('board.review.inheritGlobal')}</ListBoxItem>}
            <ListBoxItem id="native">{t('board.agent.native')}</ListBoxItem>
            <ListBoxItem id="acp">{t('board.agent.acp')}</ListBoxItem>
          </Select>
          {finalKind === 'acp' && (
            <Select
              size="sm"
              label={t('board.review.acpAgent')}
              selectedKey={finalAcpId}
              onSelectionChange={(key) => {
                if (key !== null) setFinalAcpId(String(key))
              }}
            >
              <ListBoxItem id={DEFAULT_ACP}>{t('board.review.acpDefault')}</ListBoxItem>
              {agents.map((a) => (
                <ListBoxItem key={a.id} id={a.id}>
                  {a.name}
                </ListBoxItem>
              ))}
            </Select>
          )}
          {finalKind === 'native' && (
            <>
              <ProviderModelPicker
                size="sm"
                providers={providers}
                models={finalModels}
                providerId={finalProviderId}
                modelId={finalModel}
                onChange={(provider, model) => {
                  setFinalProviderId(provider)
                  setFinalModel(model)
                }}
                emptyProviderLabel={t('board.review.defaultAssistantModel')}
                isModelDisabledWithoutProvider
              />
              {finalIncomplete && (
                <Alert
                  data-slot="board-review-final-incomplete"
                  tone="warning"
                  actions={
                    <Button
                      size="sm"
                      variant="ghost"
                      onPress={() => {
                        setFinalProviderId('')
                        setFinalModel('')
                      }}
                    >
                      {t('board.review.clearModelOverride')}
                    </Button>
                  }
                >
                  {t('board.review.incompleteModelPair')}
                </Alert>
              )}
            </>
          )}
        </div>

        <div className="m-board-review-settings__group">
          <h3 className="m-board-review-settings__group-title">{t('board.review.larkHeading')}</h3>
          <Switch size="sm" isSelected={larkEnabled} onChange={setLarkEnabled}>
            {t('board.review.larkEnabled')}
          </Switch>
          <TextField
            size="sm"
            label={t('board.review.larkReceiveId')}
            value={larkReceiveId}
            onChange={setLarkReceiveId}
            placeholder="ou_... / oc_..."
          />
          <TextField
            size="sm"
            label={t('board.review.larkDelaySecs')}
            value={larkDelaySecs}
            onChange={setLarkDelaySecs}
            placeholder="180"
          />
        </div>
      </div>

      <div className="m-board-review-settings__footer">
        {savedNotice && <span className="m-board-review-settings__saved">{t('board.review.saved')}</span>}
        <Button
          size="sm"
          variant="primary"
          isDisabled={saving || loadFailed || loaded === null || pairIncomplete || finalIncomplete}
          onPress={() => void save()}
        >
          {t('board.review.save')}
        </Button>
      </div>
    </section>
  )
}
