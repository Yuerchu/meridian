import './models-dev-batch-drawer.css'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowRight, RefreshCw } from '@keyline-icons/react/two-tone'
import { api } from '@/api'
import { Alert } from '@/components/yuerchu-ui/components/alert/alert'
import { Badge, type BadgeProps } from '@/components/yuerchu-ui/components/badge/badge'
import { Button } from '@/components/yuerchu-ui/components/button/button'
import { Checkbox } from '@/components/yuerchu-ui/components/checkbox/checkbox'
import { Drawer } from '@/components/yuerchu-ui/components/drawer/drawer'
import { EmptyState } from '@/components/yuerchu-ui/components/empty-state/empty-state'
import { Segment, SegmentedControl } from '@/components/yuerchu-ui/components/segmented-control/segmented-control'
import { Spinner } from '@/components/yuerchu-ui/components/spinner/spinner'
import { formatDecimalAmount } from '@/lib/cost-format'
import type {
  DecimalString,
  ModelsDevBatchApplyResponse,
  ModelsDevBatchPreviewItemInfoResponse,
  ModelsDevBatchPreviewResponse,
  ModelsDevPricingSourceStatus,
  ModelsDevPricingValuesInfoResponse,
} from '@/types'

type BatchFilter = 'all' | 'diff' | 'unpriced'

function sourceBadgeMeta(
  source: ModelsDevPricingSourceStatus,
  t: (key: string) => string,
): { label: string; tone: BadgeProps['tone'] } {
  switch (source) {
    case 'unpriced':
      return { label: t('settings.modelsDev.sourceUnpriced'), tone: 'warning' }
    case 'manual':
      return { label: t('settings.modelsDev.sourceManual'), tone: 'neutral' }
    case 'models_dev':
      return { label: t('settings.modelsDev.sourceModelsDev'), tone: 'accent' }
    case 'relay_override':
      return { label: t('settings.modelsDev.sourceRelayOverride'), tone: 'neutral' }
  }
}

function formatPrice(value: DecimalString | null, locale: string, noValue: string): string {
  if (value === null) return noValue
  return formatDecimalAmount(value, locale, 2, 4)
}

function pricingSignature(pricing: ModelsDevPricingValuesInfoResponse | null): string {
  if (!pricing) return ''
  return JSON.stringify([
    pricing.input_price,
    pricing.output_price,
    pricing.cache_read_price,
    pricing.cache_write_price,
    pricing.pricing_tiers,
  ])
}

export function ModelsDevBatchDrawer({
  isOpen,
  onOpenChange,
  providerId,
  providerName,
  onApplied,
}: {
  isOpen: boolean
  onOpenChange: (open: boolean) => void
  providerId: string | null
  providerName?: string
  onApplied: () => Promise<void> | void
}) {
  const { t, i18n } = useTranslation()
  const locale = i18n.resolvedLanguage ?? i18n.language
  const [preview, setPreview] = useState<ModelsDevBatchPreviewResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [applying, setApplying] = useState(false)
  const [filter, setFilter] = useState<BatchFilter>('all')
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set())
  const [error, setError] = useState<string | null>(null)
  const [staleError, setStaleError] = useState(false)
  const [appliedReport, setAppliedReport] = useState<ModelsDevBatchApplyResponse | null>(null)

  const loadPreview = useCallback(
    async (forceRefresh: boolean) => {
      setLoading(true)
      setError(null)
      setStaleError(false)
      try {
        const next = await api.modelsDev.fetchBatchPreview({
          provider_id: providerId,
          force_refresh: forceRefresh,
        })
        setPreview(next)
        // Always reset selection when a fresh preview loads so nothing is applied
        // from an earlier view.
        setSelectedIds(new Set())
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : String(reason))
      } finally {
        setLoading(false)
      }
    },
    [providerId],
  )

  useEffect(() => {
    if (!isOpen) return
    setAppliedReport(null)
    void loadPreview(false)
  }, [isOpen, loadPreview])

  const items = useMemo(() => preview?.items ?? [], [preview])

  const counts = useMemo(
    () => ({
      all: items.length,
      diff: items.filter((item) => item.has_diff).length,
      unpriced: items.filter((item) => item.source_status === 'unpriced').length,
    }),
    [items],
  )

  const visibleItems = useMemo(() => {
    if (filter === 'diff') return items.filter((item) => item.has_diff)
    if (filter === 'unpriced') return items.filter((item) => item.source_status === 'unpriced')
    return items
  }, [items, filter])

  const selectedItems = useMemo(
    () => items.filter((item) => selectedIds.has(item.config_id) && item.can_apply),
    [items, selectedIds],
  )

  const conflictingProfileNames = useMemo(() => {
    const byProfile = new Map<string, { name: string; sig: string }>()
    const conflicts = new Set<string>()
    for (const item of selectedItems) {
      const sig = pricingSignature(item.proposed_pricing)
      const prev = byProfile.get(item.profile_id)
      if (prev && prev.sig !== sig) {
        conflicts.add(item.profile_name)
      } else if (!prev) {
        byProfile.set(item.profile_id, { name: item.profile_name, sig })
      }
    }
    return Array.from(conflicts)
  }, [selectedItems])

  const toggleItem = (configId: string, checked: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (checked) next.add(configId)
      else next.delete(configId)
      return next
    })
  }

  const selectUnpriced = () => {
    setSelectedIds(
      new Set(
        items.filter((item) => item.can_apply && item.source_status === 'unpriced').map((item) => item.config_id),
      ),
    )
  }

  const selectModelsDevUpdates = () => {
    setSelectedIds(
      new Set(
        items.filter((item) => item.can_apply && item.source_status === 'models_dev').map((item) => item.config_id),
      ),
    )
  }

  const handleApply = async () => {
    if (!preview || selectedItems.length === 0 || conflictingProfileNames.length > 0 || applying) return
    setApplying(true)
    setError(null)
    setStaleError(false)
    try {
      const report = await api.modelsDev.applyBatchPrices({
        snapshot_version: preview.snapshot_version,
        items: selectedItems.map((item) => ({
          config_id: item.config_id,
          profile_id: item.profile_id,
          expected_profile_updated_at: item.profile_updated_at,
          expected_config_updated_at: item.config_updated_at,
        })),
      })
      setAppliedReport(report)
      await onApplied()
      await loadPreview(false)
    } catch (reason) {
      const msg = reason instanceof Error ? reason.message : String(reason)
      setError(msg)
      if (msg.toLowerCase().includes('stale preview')) {
        setStaleError(true)
      }
    } finally {
      setApplying(false)
    }
  }

  const noValue = t('settings.modelsDev.noValue')
  const heading = providerName
    ? t('settings.modelsDev.batchProviderTitle', { provider: providerName })
    : t('settings.modelsDev.batchTitle')

  return (
    <Drawer
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      side="right"
      size="lg"
      heading={heading}
      description={t('settings.modelsDev.batchNotice')}
      headerActions={
        <Button
          size="sm"
          variant="secondary"
          icon={<RefreshCw />}
          isPending={loading}
          onPress={() => void loadPreview(true)}
        >
          {t('settings.modelsDev.refreshSnapshot')}
        </Button>
      }
      footer={
        <>
          <span className="m-models-dev-batch__footer-count">
            {t('settings.modelsDev.selectedCount', { count: selectedItems.length })}
          </span>
          <Button variant="secondary" onPress={() => onOpenChange(false)}>
            {t('common.close')}
          </Button>
          <Button
            data-slot="models-dev-batch-apply-btn"
            isDisabled={selectedItems.length === 0 || conflictingProfileNames.length > 0 || loading}
            isPending={applying}
            onPress={() => void handleApply()}
          >
            {t('settings.modelsDev.applySelected', { count: selectedItems.length })}
          </Button>
        </>
      }
    >
      <div data-slot="models-dev-batch-drawer" className="m-models-dev-batch">
        {preview && (
          <div className="m-models-dev-batch__meta">
            <p className="m-models-dev-batch__muted">
              {t('settings.modelsDev.snapshotFetchedAt', {
                time: new Intl.DateTimeFormat(locale, {
                  dateStyle: 'medium',
                  timeStyle: 'short',
                }).format(new Date(preview.snapshot_fetched_at)),
              })}
            </p>
          </div>
        )}

        {appliedReport !== null && (
          <Alert data-slot="models-dev-batch-applied" tone="success" shouldAnnounce>
            {t('settings.modelsDev.batchApplied', {
              profiles: appliedReport.applied_profiles,
              configs: appliedReport.applied_configs,
            })}
          </Alert>
        )}

        {error !== null && (
          <Alert
            data-slot="models-dev-batch-error"
            tone="danger"
            shouldAnnounce
            actions={
              staleError ? (
                <Button size="sm" variant="secondary" onPress={() => void loadPreview(false)}>
                  {t('settings.modelsDev.repreview')}
                </Button>
              ) : undefined
            }
          >
            {error}
          </Alert>
        )}

        {conflictingProfileNames.length > 0 && (
          <Alert data-slot="models-dev-batch-conflict" tone="warning" shouldAnnounce>
            {t('settings.modelsDev.profileConflictError', {
              names: conflictingProfileNames.join('、'),
            })}
          </Alert>
        )}

        {loading && !preview ? (
          <div className="m-models-dev-batch__loading">
            <Spinner />
          </div>
        ) : (
          <>
            <div className="m-models-dev-batch__toolbar">
              <SegmentedControl
                aria-label={heading}
                size="sm"
                selectedKey={filter}
                onSelectionChange={(key) => setFilter(key as BatchFilter)}
              >
                <Segment id="all">{t('settings.modelsDev.filterAll', { count: counts.all })}</Segment>
                <Segment id="diff">{t('settings.modelsDev.filterDiff', { count: counts.diff })}</Segment>
                <Segment id="unpriced">{t('settings.modelsDev.filterUnpriced', { count: counts.unpriced })}</Segment>
              </SegmentedControl>

              <div className="m-models-dev-batch__quick">
                <Button size="sm" variant="ghost" onPress={selectUnpriced}>
                  {t('settings.modelsDev.selectUnpriced')}
                </Button>
                <Button size="sm" variant="ghost" onPress={selectModelsDevUpdates}>
                  {t('settings.modelsDev.selectModelsDev')}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  isDisabled={selectedIds.size === 0}
                  onPress={() => setSelectedIds(new Set())}
                >
                  {t('settings.modelsDev.clearSelection')}
                </Button>
              </div>
            </div>

            {visibleItems.length === 0 ? (
              <EmptyState heading={t('settings.modelsDev.batchEmpty')} headingLevel={4} size="sm" />
            ) : (
              <div className="m-models-dev-batch__list">
                {visibleItems.map((item) => (
                  <BatchPreviewRow
                    key={item.config_id}
                    item={item}
                    checked={selectedIds.has(item.config_id)}
                    onToggle={(next) => toggleItem(item.config_id, next)}
                    locale={locale}
                    noValue={noValue}
                  />
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </Drawer>
  )
}

function BatchPreviewRow({
  item,
  checked,
  onToggle,
  locale,
  noValue,
}: {
  item: ModelsDevBatchPreviewItemInfoResponse
  checked: boolean
  onToggle: (checked: boolean) => void
  locale: string
  noValue: string
}) {
  const { t } = useTranslation()
  const badge = sourceBadgeMeta(item.source_status, t)

  const disabledReason =
    item.source_status === 'relay_override'
      ? t('settings.modelsDev.relayDisabledHint')
      : item.match_status === 'unmatched_provider'
        ? t('settings.modelsDev.unmatchedProvider')
        : item.match_status === 'unmatched_model'
          ? t('settings.modelsDev.unmatchedModel')
          : !item.has_diff
            ? t('settings.modelsDev.noDiff')
            : null

  const fields: Array<{
    key: string
    label: string
    cur: DecimalString | null
    prop: DecimalString | null
  }> = [
    {
      key: 'input',
      label: t('settings.model.inputPrice'),
      cur: item.current_pricing.input_price,
      prop: item.proposed_pricing?.input_price ?? null,
    },
    {
      key: 'output',
      label: t('settings.model.outputPrice'),
      cur: item.current_pricing.output_price,
      prop: item.proposed_pricing?.output_price ?? null,
    },
    {
      key: 'cacheRead',
      label: t('settings.model.cachePrice'),
      cur: item.current_pricing.cache_read_price,
      prop: item.proposed_pricing?.cache_read_price ?? null,
    },
    {
      key: 'cacheWrite',
      label: t('settings.model.cacheWritePrice'),
      cur: item.current_pricing.cache_write_price,
      prop: item.proposed_pricing?.cache_write_price ?? null,
    },
  ]

  const curTiers = item.current_pricing.pricing_tiers.length
  const propTiers = item.proposed_pricing?.pricing_tiers.length ?? 0

  return (
    <div
      data-slot="models-dev-batch-row"
      data-source={item.source_status}
      data-disabled={!item.can_apply ? '' : undefined}
      className="m-models-dev-batch__row"
    >
      <Checkbox
        aria-label={`${item.provider_name} / ${item.model_id}`}
        isSelected={checked}
        isDisabled={!item.can_apply}
        onChange={onToggle}
      />
      <div className="m-models-dev-batch__row-body">
        <div className="m-models-dev-batch__row-head">
          <span className="m-models-dev-batch__model">{item.model_id}</span>
          <span className="m-models-dev-batch__provider">
            {item.provider_name} · {item.profile_name}
          </span>
          <Badge size="sm" tone={badge.tone}>
            {badge.label}
          </Badge>
        </div>

        {item.profile_model_count > 1 && (
          <p className="m-models-dev-batch__muted">
            {t('settings.modelsDev.sharedProfileHint', { count: item.profile_model_count })}
          </p>
        )}

        {disabledReason !== null && <p className="m-models-dev-batch__muted">{disabledReason}</p>}

        {item.proposed_pricing !== null && (
          <div className="m-models-dev-batch__diff-grid">
            {fields.map(({ key, label, cur, prop }) => {
              const changed = cur !== prop
              return (
                <div key={key} className="m-models-dev-batch__diff-cell">
                  <span className="m-models-dev-batch__diff-label">{label}</span>
                  <span className="m-models-dev-batch__diff-value" data-changed={changed ? '' : undefined}>
                    {formatPrice(cur, locale, noValue)} <ArrowRight size={12} aria-hidden />{' '}
                    {formatPrice(prop, locale, noValue)}
                  </span>
                </div>
              )
            })}
            {(curTiers > 0 || propTiers > 0) && (
              <div className="m-models-dev-batch__diff-cell">
                <span className="m-models-dev-batch__diff-label">{t('settings.model.priceTiers')}</span>
                <span
                  className="m-models-dev-batch__diff-value"
                  data-changed={
                    JSON.stringify(item.current_pricing.pricing_tiers) !==
                    JSON.stringify(item.proposed_pricing.pricing_tiers)
                      ? ''
                      : undefined
                  }
                >
                  {t('settings.modelsDev.tierCount', { count: curTiers })} <ArrowRight size={12} aria-hidden />{' '}
                  {t('settings.modelsDev.tierCount', { count: propTiers })}
                </span>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
