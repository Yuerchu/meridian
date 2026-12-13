import './models-dev-fill-drawer.css'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { RefreshCw, Search } from '@keyline-icons/react/two-tone'
import { api } from '@/api'
import { Alert } from '@/components/yuerchu-ui/components/alert/alert'
import { Badge } from '@/components/yuerchu-ui/components/badge/badge'
import { Button } from '@/components/yuerchu-ui/components/button/button'
import { Checkbox } from '@/components/yuerchu-ui/components/checkbox/checkbox'
import { Drawer } from '@/components/yuerchu-ui/components/drawer/drawer'
import { EmptyState } from '@/components/yuerchu-ui/components/empty-state/empty-state'
import { Radio, RadioGroup } from '@/components/yuerchu-ui/components/radio-group/radio-group'
import { Segment, SegmentedControl } from '@/components/yuerchu-ui/components/segmented-control/segmented-control'
import { Spinner } from '@/components/yuerchu-ui/components/spinner/spinner'
import { TextField } from '@/components/yuerchu-ui/components/text-field/text-field'
import { formatDecimalAmount } from '@/lib/cost-format'
import { buildCapabilityDiffRows, parseTokenCount, safeThreshold } from './capabilities'
import type {
  CapabilitySource,
  DecimalString,
  ModelsDevModelCandidateInfoResponse,
  ModelsDevModelLookupResponse,
  PriceTier,
  ProviderCapabilitiesInfoResponse,
  ProviderCapabilityOverrides,
} from '@/types'

export interface ModelFormCurrentValues {
  contextWindow: string
  compactThreshold: string
  maxOutput: string
  inputDraft: string
  outputDraft: string
  cacheReadDraft: string
  cacheWriteDraft: string
  pricingTiersCount: number
  overridesPricing: boolean
  overrideInputDraft: string
  overrideOutputDraft: string
  overrideCacheReadDraft: string
  overrideCacheWriteDraft: string
  overrideTiersCount: number
  currentCaps: ProviderCapabilitiesInfoResponse | null
}

export interface ModelsDevFormPatch {
  contextWindow?: string
  compactThreshold?: string
  maxOutput?: string
  priceTarget: 'profile' | 'override'
  prices?: {
    input_price: DecimalString | null
    output_price: DecimalString | null
    cache_read_price: DecimalString | null
    cache_write_price: DecimalString | null
  }
  pricingTiers?: PriceTier[]
  derivedCapabilities?: ProviderCapabilityOverrides | null
  capabilitySource?: CapabilitySource | null
}

function candidateKey(c: ModelsDevModelCandidateInfoResponse): string {
  return `${c.models_dev_provider_id}::${c.models_dev_model_id}`
}

function formatPriceCell(raw: string | DecimalString | null, locale: string, noValue: string): string {
  if (raw === null || raw.trim() === '') return noValue
  try {
    return formatDecimalAmount(raw as DecimalString, locale, 2, 4)
  } catch {
    return raw
  }
}

function formatNumberCell(raw: string | number | null, locale: string, noValue: string): string {
  if (raw === null || raw === '') return noValue
  const num = typeof raw === 'number' ? raw : Number(raw)
  if (!Number.isFinite(num)) return String(raw)
  return new Intl.NumberFormat(locale).format(num)
}

export function ModelsDevFillDrawer({
  isOpen,
  onOpenChange,
  providerId,
  modelId,
  current,
  onApply,
}: {
  isOpen: boolean
  onOpenChange: (open: boolean) => void
  providerId: string
  modelId: string
  current: ModelFormCurrentValues
  onApply: (patch: ModelsDevFormPatch) => void
}) {
  const { t, i18n } = useTranslation()
  const locale = i18n.resolvedLanguage ?? i18n.language
  const [query, setQuery] = useState(modelId)
  const [lookup, setLookup] = useState<ModelsDevModelLookupResponse | null>(null)
  const [selectedKey, setSelectedKey] = useState<string>('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [applyLimits, setApplyLimits] = useState(true)
  const [applyCapabilities, setApplyCapabilities] = useState(true)
  const [applyPrices, setApplyPrices] = useState(true)
  const [applyTiers, setApplyTiers] = useState(true)
  const [priceTarget, setPriceTarget] = useState<'profile' | 'override'>(
    current.overridesPricing ? 'override' : 'profile',
  )

  const runLookup = useCallback(
    async (searchText: string, forceRefresh: boolean) => {
      setLoading(true)
      setError(null)
      try {
        const res = await api.modelsDev.fetchModel({
          provider_id: providerId,
          model_id: modelId,
          query: searchText.trim() && searchText.trim() !== modelId ? searchText.trim() : null,
          force_refresh: forceRefresh,
        })
        setLookup(res)
        const first = res.candidates[0]
        setSelectedKey(first ? candidateKey(first) : '')
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : String(reason))
      } finally {
        setLoading(false)
      }
    },
    [providerId, modelId],
  )

  useEffect(() => {
    if (!isOpen) return
    setQuery(modelId)
    setPriceTarget(current.overridesPricing ? 'override' : 'profile')
    void runLookup(modelId, false)
  }, [isOpen, modelId, current.overridesPricing, runLookup])

  const selected = useMemo(
    () => lookup?.candidates.find((c) => candidateKey(c) === selectedKey) ?? lookup?.candidates[0] ?? null,
    [lookup, selectedKey],
  )

  const hasLimits = selected !== null && (selected.context_window !== null || selected.max_output_tokens !== null)
  const noValue = t('settings.modelsDev.noValue')
  const capabilityDiffRows = useMemo(
    () => buildCapabilityDiffRows(current.currentCaps, selected?.derived_capabilities ?? null, t, noValue),
    [current.currentCaps, selected, t, noValue],
  )
  const hasCapabilities = capabilityDiffRows.length > 0
  const hasPrices =
    selected !== null &&
    (selected.input_price !== null ||
      selected.output_price !== null ||
      selected.cache_read_price !== null ||
      selected.cache_write_price !== null)
  const hasTiers = selected !== null && selected.pricing_tiers.length > 0

  useEffect(() => {
    setApplyLimits(hasLimits)
    setApplyCapabilities(hasCapabilities)
    setApplyPrices(hasPrices)
    setApplyTiers(hasTiers)
  }, [selectedKey, hasLimits, hasCapabilities, hasPrices, hasTiers])

  const derivedThreshold = useMemo(() => {
    if (!selected?.context_window) return null
    const maxOut = selected.max_output_tokens ?? parseTokenCount(current.maxOutput) ?? null
    if (maxOut === null) return null
    return safeThreshold(selected.context_window, maxOut)
  }, [selected, current.maxOutput])

  const canSubmit =
    selected !== null &&
    ((applyLimits && hasLimits) ||
      (applyCapabilities && hasCapabilities) ||
      (applyPrices && hasPrices) ||
      (applyTiers && hasTiers))

  const handleConfirm = () => {
    if (!selected || !canSubmit) return
    const patch: ModelsDevFormPatch = { priceTarget }
    if (applyLimits && hasLimits) {
      if (selected.context_window !== null) {
        patch.contextWindow = String(selected.context_window)
        if (derivedThreshold !== null) {
          patch.compactThreshold = String(derivedThreshold)
        }
      }
      if (selected.max_output_tokens !== null) {
        patch.maxOutput = String(selected.max_output_tokens)
      }
    }
    if (applyCapabilities && hasCapabilities && selected.derived_capabilities !== null) {
      patch.derivedCapabilities = selected.derived_capabilities
      patch.capabilitySource = 'models_dev'
    }
    if (applyPrices && hasPrices) {
      patch.prices = {
        input_price: selected.input_price,
        output_price: selected.output_price,
        cache_read_price: selected.cache_read_price,
        cache_write_price: selected.cache_write_price,
      }
    }
    if (applyTiers && hasTiers) {
      patch.pricingTiers = selected.pricing_tiers
    }
    onApply(patch)
    onOpenChange(false)
  }

  const curIn = priceTarget === 'override' ? current.overrideInputDraft : current.inputDraft
  const curOut = priceTarget === 'override' ? current.overrideOutputDraft : current.outputDraft
  const curCacheRead = priceTarget === 'override' ? current.overrideCacheReadDraft : current.cacheReadDraft
  const curCacheWrite = priceTarget === 'override' ? current.overrideCacheWriteDraft : current.cacheWriteDraft

  return (
    <Drawer
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      side="right"
      size="md"
      heading={t('settings.modelsDev.fillDrawerTitle')}
      description={t('settings.modelsDev.fillScopeNote')}
      headerActions={
        <Button
          size="sm"
          variant="secondary"
          icon={<RefreshCw />}
          isPending={loading}
          onPress={() => void runLookup(query, true)}
        >
          {t('settings.modelsDev.refreshSnapshot')}
        </Button>
      }
      footer={
        <>
          <Button variant="secondary" onPress={() => onOpenChange(false)}>
            {t('common.cancel')}
          </Button>
          <Button data-slot="models-dev-fill-confirm-btn" isDisabled={!canSubmit || loading} onPress={handleConfirm}>
            {t('settings.modelsDev.applyToForm')}
          </Button>
        </>
      }
    >
      <div data-slot="models-dev-fill-drawer" className="m-models-dev-fill">
        <div className="m-models-dev-fill__search">
          <div className="m-models-dev-fill__search-input">
            <TextField
              label={t('settings.modelsDev.fillSearchLabel')}
              name="modelsDevLookupQuery"
              value={query}
              onChange={setQuery}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && query.trim()) {
                  void runLookup(query, false)
                }
              }}
            />
          </div>
          <Button
            size="sm"
            variant="secondary"
            icon={<Search />}
            isPending={loading}
            onPress={() => void runLookup(query, false)}
          >
            {t('settings.modelsDev.fillSearchAction')}
          </Button>
        </div>

        {lookup && (
          <p className="m-models-dev-fill__muted">
            {t('settings.modelsDev.snapshotFetchedAt', {
              time: new Intl.DateTimeFormat(locale, {
                dateStyle: 'medium',
                timeStyle: 'short',
              }).format(new Date(lookup.snapshot_fetched_at)),
            })}
          </p>
        )}

        {error !== null && (
          <Alert data-slot="models-dev-fill-error" tone="danger" shouldAnnounce>
            {error}
          </Alert>
        )}

        {loading && !lookup ? (
          <div className="m-models-dev-fill__loading">
            <Spinner />
          </div>
        ) : lookup && lookup.candidates.length === 0 ? (
          <EmptyState heading={t('settings.modelsDev.fillNoMatch')} headingLevel={4} size="sm" />
        ) : (
          lookup &&
          selected && (
            <>
              {lookup.candidates.length > 1 && (
                <RadioGroup
                  label={t('settings.modelsDev.fillCandidateLabel')}
                  value={candidateKey(selected)}
                  onChange={setSelectedKey}
                >
                  {lookup.candidates.map((candidate) => (
                    <Radio
                      key={candidateKey(candidate)}
                      value={candidateKey(candidate)}
                      variant="card"
                      description={
                        candidate.display_name
                          ? `${candidate.models_dev_provider_id} / ${candidate.models_dev_model_id}`
                          : candidate.models_dev_provider_id
                      }
                    >
                      <span className="m-models-dev-fill__candidate-title">
                        <span>{candidate.display_name ?? candidate.models_dev_model_id}</span>
                        <Badge size="sm" tone={candidate.match_kind === 'provider_exact' ? 'accent' : 'neutral'}>
                          {candidate.match_kind === 'provider_exact'
                            ? t('settings.modelsDev.matchExact')
                            : t('settings.modelsDev.matchCross')}
                        </Badge>
                      </span>
                    </Radio>
                  ))}
                </RadioGroup>
              )}

              {lookup.candidates.length === 1 && (
                <div className="m-models-dev-fill__candidate-title">
                  <span>
                    {selected.models_dev_provider_id} / {selected.models_dev_model_id}
                  </span>
                  <Badge size="sm" tone={selected.match_kind === 'provider_exact' ? 'accent' : 'neutral'}>
                    {selected.match_kind === 'provider_exact'
                      ? t('settings.modelsDev.matchExact')
                      : t('settings.modelsDev.matchCross')}
                  </Badge>
                </div>
              )}

              {hasLimits && (
                <div className="m-models-dev-fill__group">
                  <Checkbox isSelected={applyLimits} onChange={setApplyLimits}>
                    {t('settings.modelsDev.fillGroupLimits')}
                  </Checkbox>
                  <table className="m-models-dev-fill__table">
                    <thead>
                      <tr>
                        <th>{t('settings.modelsDev.colField')}</th>
                        <th>{t('settings.modelsDev.colCurrent')}</th>
                        <th>{t('settings.modelsDev.colProposed')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {selected.context_window !== null && (
                        <tr>
                          <td>{t('settings.model.contextWindow')}</td>
                          <td>{formatNumberCell(current.contextWindow, locale, noValue)}</td>
                          <td
                            className="m-models-dev-fill__proposed"
                            data-changed={String(selected.context_window) !== current.contextWindow ? '' : undefined}
                          >
                            {formatNumberCell(selected.context_window, locale, noValue)}
                          </td>
                        </tr>
                      )}
                      {derivedThreshold !== null && (
                        <tr>
                          <td>{t('settings.model.compactThreshold')}</td>
                          <td>{formatNumberCell(current.compactThreshold, locale, noValue)}</td>
                          <td
                            className="m-models-dev-fill__proposed"
                            data-changed={String(derivedThreshold) !== current.compactThreshold ? '' : undefined}
                          >
                            {formatNumberCell(derivedThreshold, locale, noValue)}
                          </td>
                        </tr>
                      )}
                      {selected.max_output_tokens !== null && (
                        <tr>
                          <td>{t('settings.model.maxOutput')}</td>
                          <td>{formatNumberCell(current.maxOutput, locale, noValue)}</td>
                          <td
                            className="m-models-dev-fill__proposed"
                            data-changed={String(selected.max_output_tokens) !== current.maxOutput ? '' : undefined}
                          >
                            {formatNumberCell(selected.max_output_tokens, locale, noValue)}
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              )}

              {hasCapabilities && (
                <div data-slot="models-dev-fill-capabilities" className="m-models-dev-fill__group">
                  <Checkbox isSelected={applyCapabilities} onChange={setApplyCapabilities}>
                    {t('settings.modelsDev.fillGroupCapabilities')}
                  </Checkbox>
                  <table className="m-models-dev-fill__table">
                    <thead>
                      <tr>
                        <th>{t('settings.modelsDev.colField')}</th>
                        <th>{t('settings.modelsDev.colCurrent')}</th>
                        <th>{t('settings.modelsDev.colProposed')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {capabilityDiffRows.map((row) => (
                        <tr key={row.key}>
                          <td>{row.label}</td>
                          <td>{row.current}</td>
                          <td className="m-models-dev-fill__proposed" data-changed={row.changed ? '' : undefined}>
                            {row.proposed}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {current.overridesPricing && (hasPrices || hasTiers) && (
                <SegmentedControl
                  aria-label={t('settings.modelsDev.fillTargetLabel')}
                  size="sm"
                  selectedKey={priceTarget}
                  onSelectionChange={(key) => setPriceTarget(key as 'profile' | 'override')}
                >
                  <Segment id="override">{t('settings.modelsDev.fillTargetOverride')}</Segment>
                  <Segment id="profile">{t('settings.modelsDev.fillTargetProfile')}</Segment>
                </SegmentedControl>
              )}

              {hasPrices && (
                <div className="m-models-dev-fill__group">
                  <Checkbox isSelected={applyPrices} onChange={setApplyPrices}>
                    {t('settings.modelsDev.fillGroupPrices')}
                  </Checkbox>
                  <table className="m-models-dev-fill__table">
                    <thead>
                      <tr>
                        <th>{t('settings.modelsDev.colField')}</th>
                        <th>{t('settings.modelsDev.colCurrent')}</th>
                        <th>{t('settings.modelsDev.colProposed')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(
                        [
                          [t('settings.model.inputPrice'), curIn, selected.input_price],
                          [t('settings.model.outputPrice'), curOut, selected.output_price],
                          [t('settings.model.cachePrice'), curCacheRead, selected.cache_read_price],
                          [t('settings.model.cacheWritePrice'), curCacheWrite, selected.cache_write_price],
                        ] as const
                      ).map(([label, curVal, propVal]) => (
                        <tr key={label}>
                          <td>{label}</td>
                          <td>{formatPriceCell(curVal, locale, noValue)}</td>
                          <td
                            className="m-models-dev-fill__proposed"
                            data-changed={(propVal ?? '') !== curVal ? '' : undefined}
                          >
                            {formatPriceCell(propVal, locale, noValue)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {hasTiers && (
                <div className="m-models-dev-fill__group">
                  <Checkbox isSelected={applyTiers} onChange={setApplyTiers}>
                    {t('settings.modelsDev.fillGroupTiers', { count: selected.pricing_tiers.length })}
                  </Checkbox>
                  <div className="m-models-dev-fill__tiers">
                    {selected.pricing_tiers.map((tier) => (
                      <p key={tier.min_prompt_tokens} className="m-models-dev-fill__muted">
                        {t('settings.modelsDev.tierSummary', {
                          threshold: formatNumberCell(tier.min_prompt_tokens, locale, noValue),
                          input: formatPriceCell(tier.input_price, locale, noValue),
                          output: formatPriceCell(tier.output_price, locale, noValue),
                        })}
                      </p>
                    ))}
                  </div>
                </div>
              )}
            </>
          )
        )}
      </div>
    </Drawer>
  )
}
