import './model-page.css'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Button as AriaButton, Disclosure, DisclosurePanel, Heading } from 'react-aria-components'
import { ChevronRight, CloudDownload } from '@keyline-icons/react/two-tone'
import { Checkbox, CheckboxGroup } from '@/components/yuerchu-ui/components/checkbox/checkbox'
import { Switch } from '@/components/yuerchu-ui/components/switch/switch'
import { TextField } from '@/components/yuerchu-ui/components/text-field/text-field'
import { NumberField } from '@/components/yuerchu-ui/components/number-field/number-field'
import { draftToNumber, numberToDraft } from '@/lib/number-draft'
import { Alert } from '@/components/yuerchu-ui/components/alert/alert'
import { Badge } from '@/components/yuerchu-ui/components/badge/badge'
import { Button } from '@/components/yuerchu-ui/components/button/button'
import { Segment, SegmentedControl } from '@/components/yuerchu-ui/components/segmented-control/segmented-control'
import { api } from '@/api'
import { commitPrefixBoundThinkingReset, confirmPrefixBoundThinkingChange } from '@/lib/thinking-prefix-guard'
import { assistantsWithModelConflicts } from '@/lib/assistant-model-lock'
import { assertDecimal38_18 } from '@/lib/decimal'
import { EFFORT_LADDER } from '@/lib/thinking'
import { useTemporaryFlag } from '@/hooks/use-temporary-flag'
import { SavedHint, SettingsSelect, SettingsSkeleton } from '../primitives'
import { SettingsGroup, SettingsRow } from '@/components/yuerchu-ui/components/settings-list/settings-list'
import { SettingsPage } from '../settings-page'
import { useSettingsDraft, type SettingsStack } from '../settings-stack'
import { PriceTierEditor } from './price-tier-editor'
import { ModelsDevFillDrawer, type ModelsDevFormPatch } from './models-dev-fill-drawer'
import { describeDerivedCapabilities, parseTokenCount, safeThreshold, triFrom, triTo, type Tri } from './capabilities'
import { optionalPrice, tiersFrom, tiersTo, type PriceField, type TierDraft } from './pricing'
import type {
  CapabilityDomain,
  CapabilitySource,
  DecimalString,
  DeferredToolMode,
  InterleavedReasoningField,
  ModelConfigInfoResponse,
  ModelConfigUpsertRequest,
  ModelProfileInfoResponse,
  LocalModelInfoResponse,
  PriceTier,
  PromptCacheTtl,
  ProviderCapabilitiesInfoResponse,
  ProviderCapabilityOverrides,
  ReadableMime,
  ServerToolKind,
  ThinkingEffort,
  ThinkingStyle,
} from '@/types'
import { READABLE_MIMES } from '@/types'

/** The option that creates a description rather than pointing at one. */
const NEW_PROFILE = '__new__'
const AUTO_PROTOCOL = '__auto__'
const AUTO_CACHE_TTL = '__auto__'
const AUTO_DEFAULT_EFFORT = '__auto__'
const NONE_DEFAULT_EFFORT = '__none__'
const AUTO_THINKING_STYLE = '__auto__'
const AUTO_DEFERRED_TOOL_MODE = '__auto__'
const AUTO_INTERLEAVED = '__auto__'
const NONE_INTERLEAVED = '__none__'
type DefaultEffortSelection = typeof AUTO_DEFAULT_EFFORT | typeof NONE_DEFAULT_EFFORT | ThinkingEffort
type ThinkingStyleSelection = typeof AUTO_THINKING_STYLE | ThinkingStyle
type DeferredToolModeSelection = typeof AUTO_DEFERRED_TOOL_MODE | DeferredToolMode
type InterleavedSelection = typeof AUTO_INTERLEAVED | typeof NONE_INTERLEAVED | InterleavedReasoningField
const THINKING_STYLES: readonly ThinkingStyle[] = [
  'none',
  'effort_only',
  'budget',
  'adaptive',
  'always_on',
  'toggle_off',
]
const DEFERRED_TOOL_MODES: readonly DeferredToolMode[] = [
  'none',
  'anthropic_deferred',
  'responses_client_search',
  'gemini_server_search',
]
const CACHE_TTLS: readonly PromptCacheTtl[] = ['5m', '1h', 'in_memory', '24h']
const EDITABLE_DOMAINS: CapabilityDomain[] = ['chat', 'image_gen', 'video_gen']
const PROTOCOLS_BY_DOMAIN: Record<string, readonly string[]> = {
  chat: ['openai_chat', 'openai_responses', 'anthropic_messages', 'google_generate_content', 'google_interactions'],
  image_gen: ['openai_images', 'google_image_gen', 'volcengine_seedream'],
  video_gen: ['google_veo', 'volcengine_seedance', 'kling_video', 'minimax_video', 'vidu_video', 'bailian_wan_video'],
}

function inferDomainForModel(modelId: string, apiFormat: string): CapabilityDomain {
  const lower = modelId.toLowerCase()
  if (
    lower.includes('gpt-image') ||
    lower.includes('imagen') ||
    lower.includes('seedream') ||
    lower.includes('flash-image')
  ) {
    return 'image_gen'
  }
  if (
    lower.includes('veo') ||
    lower.includes('seedance') ||
    lower.includes('kling') ||
    lower.includes('hailuo') ||
    lower.includes('vidu') ||
    lower.includes('wan')
  ) {
    return 'video_gen'
  }
  return apiFormat === 'media_native' ? 'video_gen' : 'chat'
}

type ConfirmFn = SettingsStack<unknown>['confirm']
type LimitField = 'contextWindow' | 'compactThreshold' | 'maxOutput'

function ModelFold({
  slot,
  expanded,
  onExpandedChange,
  label,
  children,
}: {
  slot: string
  expanded: boolean
  onExpandedChange: (open: boolean) => void
  label: ReactNode
  children: ReactNode
}) {
  return (
    <Disclosure
      data-slot={slot}
      className="m-model-page__fold"
      isExpanded={expanded}
      onExpandedChange={onExpandedChange}
    >
      <Heading className="m-model-page__fold-heading">
        <AriaButton slot="trigger" className="m-model-page__fold-trigger">
          {label}
          <ChevronRight size={14} aria-hidden className="m-model-page__fold-indicator" />
        </AriaButton>
      </Heading>
      <DisclosurePanel className="m-model-page__fold-panel">{expanded ? children : null}</DisclosurePanel>
    </Disclosure>
  )
}

function CapabilityTriRow({ label, value, onChange }: { label: string; value: Tri; onChange: (next: Tri) => void }) {
  const { t } = useTranslation()
  return (
    <div data-slot="capability-tri-row" className="m-model-page__tri">
      <p data-slot="capability-tri-label" className="m-model-page__muted">
        {label}
      </p>
      <SegmentedControl
        aria-label={label}
        size="sm"
        selectedKey={value}
        onSelectionChange={(key) => onChange(key as Tri)}
      >
        <Segment id="auto">{t('settings.model.capAuto')}</Segment>
        <Segment id="on">{t('settings.model.capOn')}</Segment>
        <Segment id="off">{t('settings.model.capOff')}</Segment>
      </SegmentedControl>
    </div>
  )
}

function ModelConfigEditor({
  providerId,
  modelId,
  apiFormat,
  existing,
  profiles,
  onSave,
  onDelete,
  confirm,
}: {
  providerId: string
  modelId: string
  /** Not read directly — it is here so the capability lookup re-runs when the
   *  dialect changes, which is what decides whether this model has any
   *  provider-side tools at all. */
  apiFormat: string
  existing?: ModelConfigInfoResponse
  /** Every model description on this machine, for pointing at one. */
  profiles: ModelProfileInfoResponse[]
  onSave: (input: ModelConfigUpsertRequest) => Promise<void>
  onDelete?: () => Promise<void>
  confirm: ConfirmFn
}) {
  const { t } = useTranslation()
  const [saving, setSaving] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [modelsDevOpen, setModelsDevOpen] = useState(false)
  const [saved, markSaved] = useTemporaryFlag()
  const [invalidLimits, setInvalidLimits] = useState<ReadonlySet<LimitField>>(() => new Set())
  const limitRefs = {
    contextWindow: useRef<HTMLInputElement>(null),
    compactThreshold: useRef<HTMLInputElement>(null),
    maxOutput: useRef<HTMLInputElement>(null),
  } satisfies Record<LimitField, React.RefObject<HTMLInputElement | null>>
  const [caps, setCaps] = useState<ProviderCapabilitiesInfoResponse | null>(null)
  const [localInfo, setLocalInfo] = useState<LocalModelInfoResponse | null>(null)
  const [capsError, setCapsError] = useState<string | null>(null)
  const [capsVersion, setCapsVersion] = useState(0)

  useEffect(() => {
    let cancelled = false
    setCaps(null)
    setLocalInfo(null)
    setCapsError(null)
    Promise.all([
      api.providers.getCapabilities({ provider_id: providerId, model_id: modelId }),
      apiFormat === 'litert_lm'
        ? api.providers.getLocalModel({ provider_id: providerId, force_refresh: false })
        : Promise.resolve(null),
    ])
      .then(([nextCaps, nextLocal]) => {
        if (cancelled) return
        setCaps(nextCaps ?? null)
        setLocalInfo(nextLocal ?? null)
        setCapsError(null)
      })
      .catch((reason) => {
        if (!cancelled) {
          setCapsError(reason instanceof Error ? reason.message : String(reason))
        }
      })
    return () => {
      cancelled = true
    }
  }, [providerId, modelId, apiFormat, capsVersion])

  // The window, the prices and the capability patch describe the *model*, so
  // they live on its profile and are shared by every provider reaching it.
  const profile = existing?.profile ?? null
  // No window is invented when nothing knows it: a blank, required field is
  // asked for at save, where a prefilled 128000 used to be saved as though
  // somebody had chosen it (see `no-hardcoded-model-params`).
  const defaultCtx = profile?.context_window ?? caps?.max_context_tokens ?? null
  const defaultMaxOut = profile?.max_output_tokens ?? caps?.max_output_tokens ?? null
  const defaultThreshold =
    profile?.compact_threshold ??
    (defaultCtx === null || defaultMaxOut === null ? null : safeThreshold(defaultCtx, defaultMaxOut))

  const [contextWindow, setContextWindow] = useState(defaultCtx?.toString() ?? '')
  const [compactThreshold, setCompactThreshold] = useState(defaultThreshold?.toString() ?? '')
  const [maxOutput, setMaxOutput] = useState(defaultMaxOut?.toString() ?? '')
  const [inputPrice, setInputPrice] = useState(
    profile?.input_price == null ? '' : assertDecimal38_18(profile.input_price),
  )
  const [outputPrice, setOutputPrice] = useState(
    profile?.output_price == null ? '' : assertDecimal38_18(profile.output_price),
  )
  const [cachePrice, setCachePrice] = useState(
    profile?.cache_read_price == null ? '' : assertDecimal38_18(profile.cache_read_price),
  )
  const [cacheWritePrice, setCacheWritePrice] = useState(
    profile?.cache_write_price == null ? '' : assertDecimal38_18(profile.cache_write_price),
  )
  const [cacheWrite1hPrice, setCacheWrite1hPrice] = useState(
    profile?.cache_write_1h_price == null ? '' : assertDecimal38_18(profile.cache_write_1h_price),
  )
  const [cacheTtl, setCacheTtl] = useState<PromptCacheTtl | null>(profile?.cache_ttl ?? null)
  const [initialTiers] = useState(() => {
    try {
      return { values: tiersFrom(profile?.pricing_tiers ?? []), error: null as string | null }
    } catch (error) {
      return { values: [] as TierDraft[], error: error instanceof Error ? error.message : String(error) }
    }
  })
  const [tiers, setTiers] = useState<TierDraft[]>(initialTiers.values)
  const [serverTools, setServerTools] = useState<ServerToolKind[]>(() => existing?.server_tools ?? [])
  const [serverToolPrice, setServerToolPrice] = useState(
    existing?.server_tool_price == null ? '' : assertDecimal38_18(existing.server_tool_price),
  )
  // Open when there is something in it, so a tiered model does not look
  // single-priced until someone thinks to expand a collapsed section.
  const [showTiers, setShowTiers] = useState(tiers.length > 0)
  const [initialOverrideTiers] = useState(() => {
    try {
      return { values: tiersFrom(existing?.pricing_tiers ?? []), error: null as string | null }
    } catch (error) {
      return { values: [] as TierDraft[], error: error instanceof Error ? error.message : String(error) }
    }
  })
  const [overrideTiers, setOverrideTiers] = useState<TierDraft[]>(initialOverrideTiers.values)
  const [showOverrideTiers, setShowOverrideTiers] = useState(overrideTiers.length > 0)

  const [showCaps, setShowCaps] = useState(false)
  const [derivedCapabilities, setDerivedCapabilities] = useState<ProviderCapabilityOverrides | null>(
    profile?.derived_capabilities ?? null,
  )
  const [capabilitySource, setCapabilitySource] = useState<CapabilitySource | null>(profile?.capability_source ?? null)
  const [thinkingStyle, setThinkingStyle] = useState<ThinkingStyleSelection>(AUTO_THINKING_STYLE)
  const [efforts, setEfforts] = useState<ThinkingEffort[]>([])
  // Tracks whether the whitelist was touched. Untouched means the key is left
  // out of the patch entirely, so the model keeps following L2 derived updates.
  // A ref, not state: it is only ever read back when the patch is built on
  // save, so flipping it has nothing to redraw.
  const effortsDirty = useRef(false)
  const [defaultEffort, setDefaultEffort] = useState<DefaultEffortSelection>(AUTO_DEFAULT_EFFORT)
  const [mimes, setMimes] = useState<ReadableMime[]>([])
  const mimesDirty = useRef(false)
  const [cacheTtls, setCacheTtls] = useState<PromptCacheTtl[]>([])
  const cacheTtlsDirty = useRef(false)
  const [capThinking, setCapThinking] = useState<Tri>('auto')
  const [capThinkingOff, setCapThinkingOff] = useState<Tri>('auto')
  const [capTemperature, setCapTemperature] = useState<Tri>('auto')
  const [capTopP, setCapTopP] = useState<Tri>('auto')
  const [capTools, setCapTools] = useState<Tri>('auto')
  const [capFast, setCapFast] = useState<Tri>('auto')
  const [fastBetaHeader, setFastBetaHeader] = useState('')
  const fastBetaDirty = useRef(false)
  const [capVerbosity, setCapVerbosity] = useState<Tri>('auto')
  const [capRemoteCompaction, setCapRemoteCompaction] = useState<Tri>('auto')
  const [capResponsesLite, setCapResponsesLite] = useState<Tri>('auto')
  const [deferredToolMode, setDeferredToolMode] = useState<DeferredToolModeSelection>(AUTO_DEFERRED_TOOL_MODE)
  const [interleavedField, setInterleavedField] = useState<InterleavedSelection>(AUTO_INTERLEAVED)
  const [imageTokenEstimate, setImageTokenEstimate] = useState('')
  const [fileTokenEstimate, setFileTokenEstimate] = useState('')
  const [dirty, setDirty] = useState(false)
  // Which description this model is pointed at, and what it is called. A null
  // id is a new one; picking an existing one is the whole point of the split,
  // and it replaces every field below with that profile's.
  const [profileId, setProfileId] = useState<string | null>(profile?.id ?? null)
  const [profileName, setProfileName] = useState(profile?.name ?? modelId)
  const [capabilityDomain, setCapabilityDomain] = useState<CapabilityDomain>(
    profile?.capability_domain ?? inferDomainForModel(modelId, apiFormat),
  )
  const [protocolOverride, setProtocolOverride] = useState<string>(existing?.protocol_override ?? AUTO_PROTOCOL)
  const isChatDomain = capabilityDomain === 'chat'
  // Whether this provider charges its own rates. Off is the ordinary case and
  // the four fields below stay blank rather than holding a copy of the
  // profile's — a number kept in two places is a number that comes to disagree,
  // and the backend refuses a row that carries rates it has switched off.
  const [overridesPricing, setOverridesPricing] = useState(existing?.overrides_pricing ?? false)
  const [overrideInput, setOverrideInput] = useState(
    existing?.input_price == null ? '' : assertDecimal38_18(existing.input_price),
  )
  const [overrideOutput, setOverrideOutput] = useState(
    existing?.output_price == null ? '' : assertDecimal38_18(existing.output_price),
  )
  const [overrideCache, setOverrideCache] = useState(
    existing?.cache_read_price == null ? '' : assertDecimal38_18(existing.cache_read_price),
  )
  const [overrideCacheWrite, setOverrideCacheWrite] = useState(
    existing?.cache_write_price == null ? '' : assertDecimal38_18(existing.cache_write_price),
  )
  const [overrideCacheWrite1h, setOverrideCacheWrite1h] = useState(
    existing?.cache_write_1h_price == null ? '' : assertDecimal38_18(existing.cache_write_1h_price),
  )
  // Either stored tier table can be unreadable, and a decode failure is an
  // error rather than an empty table — the same rule the backend keeps. The
  // profile's is reported first because it is the one almost every row has.
  const [priceError, setPriceError] = useState<string | null>(initialTiers.error ?? initialOverrideTiers.error)
  // Which price boxes the last save attempt refused. The pair rule fails on a
  // field the reader may have scrolled past, so the box is marked and brought
  // into view rather than named only in a sentence under the button.
  const [invalidPrices, setInvalidPrices] = useState<ReadonlySet<PriceField>>(() => new Set())
  const priceRefs = {
    input: useRef<HTMLInputElement>(null),
    output: useRef<HTMLInputElement>(null),
    cache: useRef<HTMLInputElement>(null),
    cacheWrite: useRef<HTMLInputElement>(null),
    cacheWrite1h: useRef<HTMLInputElement>(null),
    serverTool: useRef<HTMLInputElement>(null),
    overrideInput: useRef<HTMLInputElement>(null),
    overrideOutput: useRef<HTMLInputElement>(null),
    overrideCache: useRef<HTMLInputElement>(null),
    overrideCacheWrite: useRef<HTMLInputElement>(null),
    overrideCacheWrite1h: useRef<HTMLInputElement>(null),
  } satisfies Record<PriceField, React.RefObject<HTMLInputElement | null>>

  // The page's own draft. Keyed by provider and model, so the same model on
  // two providers is two drafts.
  useSettingsDraft('provider', `model:${providerId}/${modelId}`, dirty)

  useEffect(() => {
    if (!existing && caps) {
      if (caps.max_context_tokens) {
        setContextWindow(caps.max_context_tokens.toString())
        if (caps.max_output_tokens) {
          setCompactThreshold(safeThreshold(caps.max_context_tokens, caps.max_output_tokens).toString())
        }
      }
      if (caps.max_output_tokens) setMaxOutput(caps.max_output_tokens.toString())
    }
  }, [caps, existing])

  /**
   * Show one description's capability patch.
   *
   * The efforts list is seeded from the *resolved* capabilities so the user
   * edits a diff of reality rather than a blank slate; the two tri-states come
   * from the patch itself, because `auto` and an explicit value are what they
   * exist to tell apart.
   *
   * Called from two places, and it has to be: the picker below replaces every
   * other field with the chosen description's, and `buildOverrides` starts
   * from that description's own map and then *deletes* every key this form
   * reports as `auto`. Left seeded from the description the page opened on, a
   * switch to another one saves it with its own overrides removed — which is
   * exactly the "silently rewrite what three other providers read" the
   * picker's note promises not to do.
   */
  const showCapabilities = useCallback(
    (saved: ProviderCapabilityOverrides | null | undefined) => {
      const patch = saved ?? {}
      setThinkingStyle(patch.thinking_style ?? AUTO_THINKING_STYLE)
      setEfforts(
        patch.supported_efforts ?? (caps ? EFFORT_LADDER.filter((e) => caps.supported_efforts.includes(e)) : []),
      )
      effortsDirty.current = patch.supported_efforts !== undefined
      setDefaultEffort(
        patch.default_effort === undefined
          ? AUTO_DEFAULT_EFFORT
          : patch.default_effort === null
            ? NONE_DEFAULT_EFFORT
            : patch.default_effort,
      )
      setMimes(patch.readable_mime_types ?? [...(caps?.readable_mime_types ?? [])])
      mimesDirty.current = patch.readable_mime_types !== undefined
      setCacheTtls(patch.supported_cache_ttls ?? [...(caps?.supported_cache_ttls ?? [])])
      cacheTtlsDirty.current = patch.supported_cache_ttls !== undefined
      setCapThinking(triFrom(patch.supports_thinking))
      setCapThinkingOff(triFrom(patch.supports_thinking_off))
      setCapTemperature(triFrom(patch.supports_temperature))
      setCapTopP(triFrom(patch.supports_top_p))
      setCapTools(triFrom(patch.supports_tools))
      setCapFast(triFrom(patch.supports_fast))
      fastBetaDirty.current = patch.fast_mode_headers !== undefined
      setFastBetaHeader(
        patch.fast_mode_headers !== undefined
          ? (patch.fast_mode_headers['anthropic-beta'] ?? '')
          : (caps?.fast_mode_headers?.['anthropic-beta'] ?? ''),
      )
      setCapVerbosity(triFrom(patch.supports_verbosity))
      setCapRemoteCompaction(triFrom(patch.supports_remote_compaction))
      setCapResponsesLite(triFrom(patch.responses_lite))
      setDeferredToolMode(patch.deferred_tool_mode ?? AUTO_DEFERRED_TOOL_MODE)
      setInterleavedField(
        patch.interleaved_reasoning_field === undefined
          ? AUTO_INTERLEAVED
          : patch.interleaved_reasoning_field === null
            ? NONE_INTERLEAVED
            : patch.interleaved_reasoning_field,
      )
      setImageTokenEstimate(patch.image_token_estimate != null ? String(patch.image_token_estimate) : '')
      setFileTokenEstimate(patch.file_token_estimate != null ? String(patch.file_token_estimate) : '')
    },
    [caps],
  )

  useEffect(() => {
    if (!caps && !capsError) return
    showCapabilities(profile?.capability_overrides)
  }, [caps, capsError, profile, showCapabilities])

  const profileOptions = useMemo(
    () => [
      { value: NEW_PROFILE, label: t('settings.model.newProfile') },
      ...profiles.map((candidate) => ({ value: candidate.id, label: candidate.name })),
    ],
    [profiles, t],
  )

  /**
   * Says how far an edit reaches before it is made.
   *
   * A window shared by three providers is one window, and changing it from here
   * changes it for all of them. That is the feature, and it is also the thing
   * somebody would not expect from a page titled with one provider's model.
   */
  const sharedNote = useMemo(() => {
    const count = profiles.find((candidate) => candidate.id === profileId)?.model_count ?? 0
    return count > 1 ? t('settings.model.sharedBy', { count }) : undefined
  }, [profileId, profiles, t])

  /**
   * Pointing at a different description replaces the form with that one's
   * values rather than keeping what was typed. Keeping it would save the old
   * numbers onto the new profile and silently rewrite a description three other
   * providers are reading.
   */
  const handleProfileChange = (next: string) => {
    setDirty(true)
    if (next === NEW_PROFILE) {
      setProfileId(null)
      setProfileName(modelId)
      setCapabilityDomain(inferDomainForModel(modelId, apiFormat))
      setDerivedCapabilities(null)
      setCapabilitySource(null)
      // A description that does not exist yet carries no patch. Leaving the
      // old one's tri-states in place would pin the new description with
      // overrides nobody chose for it.
      showCapabilities(null)
      return
    }
    const chosen = profiles.find((candidate) => candidate.id === next)
    if (!chosen) return
    setDerivedCapabilities(chosen.derived_capabilities ?? null)
    setCapabilitySource(chosen.capability_source ?? null)
    showCapabilities(chosen.capability_overrides)
    setProfileId(chosen.id)
    setProfileName(chosen.name)
    setCapabilityDomain(chosen.capability_domain ?? 'chat')
    setContextWindow(chosen.context_window.toString())
    setCompactThreshold(chosen.compact_threshold.toString())
    setMaxOutput(chosen.max_output_tokens?.toString() ?? '')
    setInputPrice(chosen.input_price ?? '')
    setOutputPrice(chosen.output_price ?? '')
    setCachePrice(chosen.cache_read_price ?? '')
    setCacheWritePrice(chosen.cache_write_price ?? '')
    setCacheWrite1hPrice(chosen.cache_write_1h_price ?? '')
    setCacheTtl(chosen.cache_ttl)
    setTiers(tiersFrom(chosen.pricing_tiers))
    setShowTiers(chosen.pricing_tiers.length > 0)
  }

  const buildOverrides = (): ProviderCapabilityOverrides | null => {
    const chosen = profileId ? profiles.find((candidate) => candidate.id === profileId) : null
    const next: ProviderCapabilityOverrides = { ...((chosen ?? profile)?.capability_overrides ?? {}) }
    if (thinkingStyle === AUTO_THINKING_STYLE) delete next.thinking_style
    else next.thinking_style = thinkingStyle
    if (effortsDirty.current) next.supported_efforts = efforts
    else delete next.supported_efforts
    if (defaultEffort === AUTO_DEFAULT_EFFORT) delete next.default_effort
    else if (defaultEffort === NONE_DEFAULT_EFFORT) next.default_effort = null
    else next.default_effort = defaultEffort
    if (mimesDirty.current) next.readable_mime_types = mimes
    else delete next.readable_mime_types
    if (cacheTtlsDirty.current) next.supported_cache_ttls = cacheTtls
    else delete next.supported_cache_ttls
    const setTri = (
      key:
        | 'supports_thinking'
        | 'supports_thinking_off'
        | 'supports_temperature'
        | 'supports_top_p'
        | 'supports_tools'
        | 'supports_fast'
        | 'supports_verbosity'
        | 'supports_remote_compaction'
        | 'responses_lite',
      tri: Tri,
    ) => {
      const value = triTo(tri)
      if (value === undefined) delete next[key]
      else next[key] = value
    }
    setTri('supports_thinking', capThinking)
    setTri('supports_thinking_off', capThinkingOff)
    setTri('supports_temperature', capTemperature)
    setTri('supports_top_p', capTopP)
    setTri('supports_tools', capTools)
    setTri('supports_fast', capFast)
    setTri('supports_verbosity', capVerbosity)
    setTri('supports_remote_compaction', capRemoteCompaction)
    setTri('responses_lite', capResponsesLite)
    if (fastBetaDirty.current) {
      const trimmed = fastBetaHeader.trim()
      next.fast_mode_headers = trimmed ? { 'anthropic-beta': trimmed } : {}
    } else {
      delete next.fast_mode_headers
    }
    if (deferredToolMode === AUTO_DEFERRED_TOOL_MODE) delete next.deferred_tool_mode
    else next.deferred_tool_mode = deferredToolMode
    if (interleavedField === AUTO_INTERLEAVED) delete next.interleaved_reasoning_field
    else if (interleavedField === NONE_INTERLEAVED) next.interleaved_reasoning_field = null
    else next.interleaved_reasoning_field = interleavedField
    const parsedImgTokens = parseTokenCount(imageTokenEstimate)
    if (imageTokenEstimate.trim() === '') delete next.image_token_estimate
    else if (parsedImgTokens !== undefined) next.image_token_estimate = parsedImgTokens
    const parsedFileTokens = parseTokenCount(fileTokenEstimate)
    if (fileTokenEstimate.trim() === '') delete next.file_token_estimate
    else if (parsedFileTokens !== undefined) next.file_token_estimate = parsedFileTokens
    return Object.keys(next).length > 0 ? next : null
  }

  const resetOverrides = () => {
    effortsDirty.current = false
    mimesDirty.current = false
    cacheTtlsDirty.current = false
    fastBetaDirty.current = false
    setThinkingStyle(AUTO_THINKING_STYLE)
    setDefaultEffort(AUTO_DEFAULT_EFFORT)
    setCapThinking('auto')
    setCapThinkingOff('auto')
    setCapTemperature('auto')
    setCapTopP('auto')
    setCapTools('auto')
    setCapFast('auto')
    setFastBetaHeader(caps?.fast_mode_headers?.['anthropic-beta'] ?? '')
    setCapVerbosity('auto')
    setCapRemoteCompaction('auto')
    setCapResponsesLite('auto')
    setDeferredToolMode(AUTO_DEFERRED_TOOL_MODE)
    setInterleavedField(AUTO_INTERLEAVED)
    setImageTokenEstimate('')
    setFileTokenEstimate('')
    if (caps) {
      setEfforts(EFFORT_LADDER.filter((e) => caps.supported_efforts.includes(e)))
      setMimes([...(caps.readable_mime_types ?? [])])
      setCacheTtls([...(caps.supported_cache_ttls ?? [])])
    } else {
      setEfforts([])
      setMimes([])
      setCacheTtls([])
    }
    setDirty(true)
  }

  const clearDerivedCapabilities = () => {
    setDerivedCapabilities(null)
    setCapabilitySource('manual')
    setDirty(true)
  }

  const handleSave = async () => {
    if (saving) return
    if (apiFormat === 'litert_lm' && (caps === null || localInfo === null || capsError !== null)) {
      setPriceError(t('settings.localModel.capabilitiesError'))
      return
    }
    const refuse = (message: string, fields: PriceField[]) => {
      setPriceError(message)
      setInvalidLimits(new Set())
      setInvalidPrices(new Set(fields))
      const first = fields.map((field) => priceRefs[field].current).find((el) => el !== null)
      first?.scrollIntoView?.({ block: 'center' })
      first?.focus()
    }
    const labels: Record<PriceField, string> = {
      input: t('settings.model.inputPrice'),
      output: t('settings.model.outputPrice'),
      cache: t('settings.model.cachePrice'),
      cacheWrite: t('settings.model.cacheWritePrice'),
      cacheWrite1h: t('settings.model.cacheWrite1hPrice'),
      serverTool: t('settings.model.serverToolPrice'),
      overrideInput: t('settings.model.inputPrice'),
      overrideOutput: t('settings.model.outputPrice'),
      overrideCache: t('settings.model.cachePrice'),
      overrideCacheWrite: t('settings.model.cacheWritePrice'),
      overrideCacheWrite1h: t('settings.model.cacheWrite1hPrice'),
    }
    const limitLabels: Record<LimitField, string> = {
      contextWindow: t('settings.model.contextWindow'),
      compactThreshold: t('settings.model.compactThreshold'),
      maxOutput: t('settings.model.maxOutput'),
    }
    const limits: Partial<Record<LimitField, number | null>> = isChatDomain
      ? {}
      : { contextWindow: 0, compactThreshold: 0, maxOutput: null }
    if (isChatDomain) {
      for (const [field, raw, optional] of [
        ['contextWindow', contextWindow, false],
        ['compactThreshold', compactThreshold, false],
        ['maxOutput', maxOutput, false],
      ] as const) {
        const blank = raw.trim() === ''
        const value = optional && blank ? null : parseTokenCount(raw)
        if (value === undefined) {
          setPriceError(
            t(blank ? 'settings.model.limitRequiredError' : 'settings.model.limitInvalidError', {
              field: limitLabels[field],
            }),
          )
          setInvalidPrices(new Set())
          setInvalidLimits(new Set([field]))
          limitRefs[field].current?.scrollIntoView?.({ block: 'center' })
          limitRefs[field].current?.focus()
          return
        }
        limits[field] = value
      }
      for (const [raw, label] of [
        [imageTokenEstimate, t('settings.model.imageTokenEstimate')],
        [fileTokenEstimate, t('settings.model.fileTokenEstimate')],
      ] as const) {
        if (raw.trim() !== '' && parseTokenCount(raw) === undefined) {
          setPriceError(t('settings.model.limitInvalidError', { field: label }))
          setInvalidPrices(new Set())
          setInvalidLimits(new Set())
          return
        }
      }
    }
    if (localInfo !== null && typeof limits.contextWindow === 'number') {
      const maximum = localInfo.max_context_tokens
      if (
        (maximum !== null &&
          (limits.contextWindow > maximum || (!localInfo.is_dynamic_context && limits.contextWindow !== maximum))) ||
        (typeof limits.maxOutput === 'number' && limits.maxOutput > limits.contextWindow)
      ) {
        setPriceError(t('settings.localModel.budgetError'))
        setInvalidLimits(new Set(['contextWindow', 'maxOutput']))
        return
      }
    }
    const parsed: Partial<Record<PriceField, DecimalString | null>> = {}
    for (const [field, raw] of [
      ['input', inputPrice],
      ['output', outputPrice],
      ['cache', cachePrice],
      ['cacheWrite', cacheWritePrice],
      ['cacheWrite1h', cacheWrite1hPrice],
      ['serverTool', serverToolPrice],
      ['overrideInput', overrideInput],
      ['overrideOutput', overrideOutput],
      ['overrideCache', overrideCache],
      ['overrideCacheWrite', overrideCacheWrite],
      ['overrideCacheWrite1h', overrideCacheWrite1h],
    ] as const) {
      try {
        parsed[field] = optionalPrice(raw)
      } catch {
        refuse(t('settings.model.priceInvalidError', { field: labels[field] }), [field])
        return
      }
    }
    const input = parsed.input ?? null
    const output = parsed.output ?? null
    if ((input == null) !== (output == null)) {
      refuse(t('settings.model.pricePairError'), [input == null ? 'input' : 'output'])
      return
    }
    let priceTiers: PriceTier[]
    try {
      priceTiers = tiersTo(tiers)
    } catch (error) {
      refuse(error instanceof Error ? error.message : String(error), [])
      return
    }
    if (priceTiers.length > 0 && input == null) {
      refuse(t('settings.model.tierNeedsBaseError'), ['input', 'output'])
      return
    }
    // The same pairing rule as the profile's, on this provider's own rates:
    // half a rate set prices nothing.
    const overrideIn = overridesPricing ? (parsed.overrideInput ?? null) : null
    const overrideOut = overridesPricing ? (parsed.overrideOutput ?? null) : null
    if ((overrideIn == null) !== (overrideOut == null)) {
      refuse(t('settings.model.pricePairError'), [overrideIn == null ? 'overrideInput' : 'overrideOutput'])
      return
    }
    // And the same tier rules, on this provider's own rates. Tiers replace a
    // base rate above a threshold, so without one underneath them there is
    // nothing for them to replace.
    let overridePriceTiers: PriceTier[] = []
    if (overridesPricing) {
      try {
        overridePriceTiers = tiersTo(overrideTiers)
      } catch (error) {
        refuse(error instanceof Error ? error.message : String(error), [])
        return
      }
      if (overridePriceTiers.length > 0 && overrideIn == null) {
        refuse(t('settings.model.tierNeedsBaseError'), ['overrideInput', 'overrideOutput'])
        return
      }
    }
    const prices = {
      input_price: input,
      output_price: output,
      cache_read_price: parsed.cache ?? null,
      cache_write_price: parsed.cacheWrite ?? null,
      cache_write_1h_price: parsed.cacheWrite1h ?? null,
      cache_ttl: cacheTtl,
      pricing_tiers: priceTiers,
    }
    setPriceError(null)
    setInvalidPrices(new Set())
    setInvalidLimits(new Set())
    // Only the fields that decide whether a bound assistant still fits. Editing
    // a price must not be refused for a mismatch this save does not touch.
    const limitsChanged =
      isChatDomain &&
      (!existing ||
        limits.contextWindow !== existing.profile.context_window ||
        (limits.maxOutput ?? null) !== existing.profile.max_output_tokens ||
        triTo(capThinking) !== existing.profile.capability_overrides?.supports_thinking ||
        derivedCapabilities?.supports_thinking !== existing.profile.derived_capabilities?.supports_thinking)
    if (limitsChanged) {
      let assistants
      try {
        assistants = await api.assistants.list()
      } catch (error) {
        setPriceError(error instanceof Error ? error.message : t('settings.model.boundAssistantsLoadError'))
        return
      }
      const savedThinking =
        capThinking === 'off'
          ? false
          : capThinking === 'on'
            ? true
            : (derivedCapabilities?.supports_thinking ?? caps?.supports_thinking ?? null)
      const conflicting = assistantsWithModelConflicts(assistants, providerId, modelId, {
        contextWindow: limits.contextWindow!,
        maxOutput: limits.maxOutput ?? null,
        supportsThinking: savedThinking,
      })
      if (conflicting.length > 0) {
        const shown = conflicting.slice(0, 3)
        const details = shown.flatMap(({ assistant, conflicts }) =>
          conflicts.map((conflict) => {
            if (conflict === 'context') {
              return t('settings.model.boundAssistantContext', {
                name: assistant.name,
                limit: assistant.context_limit,
                window: limits.contextWindow!,
              })
            }
            if (conflict === 'output') {
              // Both are set: boundAssistantConflicts only names this when the
              // assistant has an override and the model has a maximum.
              return t('settings.model.boundAssistantOutput', {
                name: assistant.name,
                limit: assistant.max_tokens!,
                max: limits.maxOutput!,
              })
            }
            return t('settings.model.boundAssistantThinking', { name: assistant.name })
          }),
        )
        if (conflicting.length > shown.length) {
          details.push(t('settings.model.boundAssistantsMore', { remaining: conflicting.length - shown.length }))
        }
        setPriceError(
          t('settings.model.boundAssistantsRefused', {
            details: details.join(t('settings.model.boundAssistantSeparator')),
          }),
        )
        setInvalidLimits(new Set(['contextWindow']))
        limitRefs.contextWindow.current?.scrollIntoView?.({ block: 'center' })
        limitRefs.contextWindow.current?.focus()
        return
      }
    }
    const initialServerTools = [...(existing?.server_tools ?? [])].sort()
    const nextServerTools = [...serverTools].sort()
    const serverToolsChanged = JSON.stringify(initialServerTools) !== JSON.stringify(nextServerTools)
    const thinkingScope = { assistant_id: null, provider_id: providerId, model_id: modelId }
    let affectedConversations = 0
    if (serverToolsChanged) {
      try {
        const guard = await confirmPrefixBoundThinkingChange(thinkingScope, confirm, t)
        if (!guard.proceed) return
        affectedConversations = guard.affectedConversations
      } catch (error) {
        setPriceError(error instanceof Error ? error.message : String(error))
        return
      }
    }
    setSaving(true)
    try {
      await onSave({
        provider_id: providerId,
        model_id: modelId,
        profile: {
          // The profile this model is pointed at, which the picker above may
          // have changed. A null id creates one; naming an existing one is how
          // a second provider stops repeating the first.
          id: profileId,
          name: profileName.trim() || modelId,
          capability_domain: capabilityDomain,
          context_window: isChatDomain ? limits.contextWindow! : 0,
          compact_threshold: isChatDomain ? limits.compactThreshold! : 0,
          max_output_tokens: limits.maxOutput ?? null,
          ...prices,
          capability_overrides: isChatDomain ? buildOverrides() : null,
          derived_capabilities: isChatDomain ? derivedCapabilities : null,
          capability_source: isChatDomain ? capabilitySource : null,
        },
        protocol_override: protocolOverride === AUTO_PROTOCOL ? null : protocolOverride,
        overrides_pricing: overridesPricing,
        // Blank whenever the switch is off, which the backend enforces too: the
        // columns are read at all only when it is on, so leaving a copy of the
        // profile's rates in them would be a second answer to what this costs.
        input_price: overrideIn,
        output_price: overrideOut,
        cache_read_price: overridesPricing ? (parsed.overrideCache ?? null) : null,
        cache_write_price: overridesPricing ? (parsed.overrideCacheWrite ?? null) : null,
        cache_write_1h_price: overridesPricing ? (parsed.overrideCacheWrite1h ?? null) : null,
        // Blank with the switch off, like the four rates above it. Overriding
        // takes the whole rate set rather than filling blanks in from the
        // profile, so a relay with its own long-context threshold has to be
        // able to say so here — sending `[]` unconditionally dropped it.
        pricing_tiers: overridePriceTiers,
        server_tool_price: parsed.serverTool ?? null,
        // What the user asked for, not what is currently supported. Filtering here
        // against `caps` looked like defence and was a way to lose the setting:
        // capabilities load asynchronously, so a save while that request was still
        // in flight — or after it failed — silently wrote an empty list over a
        // switch the user had just turned on. The narrowing that matters happens
        // per turn in `resolve_turn_params`, where the model's support is known
        // for certain and a stale name costs nothing.
        server_tools: serverTools.length > 0 ? serverTools : null,
      })
      await commitPrefixBoundThinkingReset(thinkingScope, affectedConversations)
    } catch (error) {
      // The backend refuses for reasons the form cannot see — a plan review
      // holding the model, a conversation set that moved mid-save. Unsaid, the
      // editor stays open with nothing changed and reads as a dead button.
      setPriceError(error instanceof Error ? error.message : String(error))
      return
    } finally {
      setSaving(false)
    }
    setDirty(false)
    setCapsVersion((n) => n + 1)
    markSaved()
  }

  const handleDelete = async () => {
    if (!onDelete || deleting) return
    if (
      !(await confirm({
        description: t('settings.confirmDelete.modelConfig'),
        confirmLabel: t('common.delete'),
        tone: 'danger',
      }))
    )
      return
    setDeleting(true)
    setPriceError(null)
    try {
      await onDelete()
    } catch (error) {
      setPriceError(error instanceof Error ? error.message : String(error))
      setDeleting(false)
    }
  }

  const effectiveDefaultEffort: ThinkingEffort | null =
    defaultEffort === AUTO_DEFAULT_EFFORT
      ? (caps?.default_effort ?? null)
      : defaultEffort === NONE_DEFAULT_EFFORT
        ? null
        : defaultEffort
  const defaultEffortConflict =
    effectiveDefaultEffort !== null &&
    (effortsDirty.current || defaultEffort !== AUTO_DEFAULT_EFFORT) &&
    !efforts.includes(effectiveDefaultEffort)

  // Every control in here overrides the default height down to 28px, which is
  // a deliberate density for a form of this many fields and a pointer. The
  // coarse-pointer variants put the extra height back where a finger is doing
  // the aiming and leave the desktop exactly as it was.
  const form = (
    <div data-slot="model-config-editor" className="m-model-page__editor">
      {capsError !== null && (
        <Alert
          data-slot="model-capabilities-error"
          tone="danger"
          shouldAnnounce
          heading={t(
            apiFormat === 'litert_lm' ? 'settings.localModel.capabilitiesError' : 'settings.model.capabilitiesError',
          )}
        >
          {capsError}
        </Alert>
      )}
      {localInfo !== null && (
        <SettingsRow label={t('settings.localModel.context')} description={t('settings.localModel.contextHint')}>
          <p className="m-model-page__value">
            {localInfo.max_context_tokens === null
              ? t('settings.localModel.unavailable')
              : localInfo.max_context_tokens.toLocaleString()}{' '}
            ·{' '}
            {t(
              localInfo.max_context_tokens === null
                ? 'settings.localModel.unavailable'
                : localInfo.is_dynamic_context
                  ? 'settings.localModel.dynamic'
                  : 'settings.localModel.static',
            )}
          </p>
        </SettingsRow>
      )}
      {isChatDomain && (
        <>
          <div data-slot="model-config-limits" className="m-model-page__grid">
            <NumberField
              isRequired
              isInvalid={invalidLimits.has('contextWindow')}
              label={t('settings.model.contextWindow')}
              value={draftToNumber(contextWindow)}
              onChange={(value) => {
                setContextWindow(numberToDraft(value))
                setDirty(true)
              }}
              ref={limitRefs.contextWindow}
              name={`modelContextWindow-${modelId}`}
              formatOptions={{ maximumFractionDigits: 0 }}
            />
            <NumberField
              isRequired
              isInvalid={invalidLimits.has('compactThreshold')}
              label={t('settings.model.compactThreshold')}
              value={draftToNumber(compactThreshold)}
              onChange={(value) => {
                setCompactThreshold(numberToDraft(value))
                setDirty(true)
              }}
              ref={limitRefs.compactThreshold}
              name={`modelCompactThreshold-${modelId}`}
              formatOptions={{ maximumFractionDigits: 0 }}
            />
          </div>
          <NumberField
            isInvalid={invalidLimits.has('maxOutput')}
            isRequired
            label={t('settings.model.maxOutput')}
            description={t('settings.model.maxOutputHint')}
            value={draftToNumber(maxOutput)}
            onChange={(value) => {
              setMaxOutput(numberToDraft(value))
              setDirty(true)
            }}
            ref={limitRefs.maxOutput}
            name={`modelMaxOutput-${modelId}`}
            formatOptions={{ maximumFractionDigits: 0 }}
          />
        </>
      )}
      {/* Four rates, all per million tokens. The two cache boxes are blank by
          default and blank means "priced like input" — which is what every
          provider but Anthropic does, and what the usage report bills them at. */}
      <div data-slot="model-config-prices" className="m-model-page__grid">
        <TextField
          isInvalid={invalidPrices.has('input')}
          label={t('settings.model.inputPrice')}
          ref={priceRefs.input}
          name={`modelInputPrice-${modelId}`}
          inputMode="decimal"
          value={inputPrice}
          onChange={(e) => {
            setInputPrice(e)
            setDirty(true)
          }}
        />
        <TextField
          isInvalid={invalidPrices.has('output')}
          label={t('settings.model.outputPrice')}
          ref={priceRefs.output}
          name={`modelOutputPrice-${modelId}`}
          inputMode="decimal"
          value={outputPrice}
          onChange={(e) => {
            setOutputPrice(e)
            setDirty(true)
          }}
        />
        <TextField
          isInvalid={invalidPrices.has('cache')}
          label={t('settings.model.cachePrice')}
          ref={priceRefs.cache}
          name={`modelCachePrice-${modelId}`}
          inputMode="decimal"
          value={cachePrice}
          onChange={(e) => {
            setCachePrice(e)
            setDirty(true)
          }}
          placeholder="—"
          description={t('settings.model.cachePriceHint')}
        />
        <TextField
          isInvalid={invalidPrices.has('cacheWrite')}
          label={t('settings.model.cacheWritePrice')}
          ref={priceRefs.cacheWrite}
          name={`modelCacheWritePrice-${modelId}`}
          inputMode="decimal"
          value={cacheWritePrice}
          onChange={(e) => {
            setCacheWritePrice(e)
            setDirty(true)
          }}
          placeholder="—"
          description={t('settings.model.cacheWritePriceHint')}
        />
        {((caps?.supported_cache_ttls?.includes('1h') ?? false) || cacheWrite1hPrice.trim() !== '') && (
          <TextField
            isInvalid={invalidPrices.has('cacheWrite1h')}
            label={t('settings.model.cacheWrite1hPrice')}
            ref={priceRefs.cacheWrite1h}
            name={`modelCacheWrite1hPrice-${modelId}`}
            inputMode="decimal"
            value={cacheWrite1hPrice}
            onChange={(e) => {
              setCacheWrite1hPrice(e)
              setDirty(true)
            }}
            placeholder="—"
            description={t('settings.model.cacheWrite1hPriceHint')}
          />
        )}
      </div>
      {isChatDomain && ((caps?.supported_cache_ttls?.length ?? 0) > 0 || cacheTtl !== null) && (
        <SettingsRow label={t('settings.model.cacheTtl')} description={t('settings.model.cacheTtlHint')}>
          <SettingsSelect
            ariaLabel={t('settings.model.cacheTtl')}
            value={cacheTtl === null ? AUTO_CACHE_TTL : cacheTtl}
            options={[
              {
                value: AUTO_CACHE_TTL,
                label: caps?.default_cache_ttl
                  ? t('settings.model.cacheTtlAuto', { value: t(`settings.cacheTtl.${caps.default_cache_ttl}`) })
                  : t('settings.model.cacheTtlAutoPlain'),
              },
              ...Array.from(
                new Set<PromptCacheTtl>([
                  ...(caps?.supported_cache_ttls ?? []),
                  ...(cacheTtl !== null ? [cacheTtl] : []),
                ]),
              ).map((ttl) => ({ value: ttl, label: t(`settings.cacheTtl.${ttl}`) })),
            ]}
            onChange={(next) => {
              setCacheTtl(next === AUTO_CACHE_TTL ? null : (next as PromptCacheTtl))
              setDirty(true)
            }}
          />
        </SettingsRow>
      )}
      {/* Only where the model has any. Elsewhere this is not a switch that is
          off, it is a thing that does not exist — and an empty section reads as
          a feature that failed to load. */}
      {isChatDomain && (caps?.server_tools?.length ?? 0) > 0 && (
        <div data-slot="server-tools" className="m-model-page__tools">
          <CheckboxGroup
            data-slot="server-tool-options"
            label={t('settings.model.serverTools')}
            orientation="horizontal"
            value={serverTools}
            onChange={(next) => {
              // Typed names only: what was kept, then what was just ticked. A
              // stored tool the provider no longer offers has no box and stays.
              const added = (caps?.server_tools ?? []).filter(
                (name) => next.includes(name) && !serverTools.includes(name),
              )
              setServerTools([...serverTools.filter((name) => next.includes(name)), ...added])
              setDirty(true)
            }}
          >
            {caps?.server_tools?.map((name) => (
              <Checkbox key={name} value={name}>
                {t(`settings.model.serverTool.${name}`, name)}
              </Checkbox>
            ))}
          </CheckboxGroup>
          <TextField
            isInvalid={invalidPrices.has('serverTool')}
            label={t('settings.model.serverToolPrice')}
            ref={priceRefs.serverTool}
            name={`modelServerToolPrice-${modelId}`}
            inputMode="decimal"
            value={serverToolPrice}
            onChange={(e) => {
              setServerToolPrice(e)
              setDirty(true)
            }}
            placeholder="5"
            description={t('settings.model.serverToolPriceHint')}
          />
          <p data-slot="server-tools-hint" className="m-model-page__muted">
            {t('settings.model.serverToolsHint')}
          </p>
        </div>
      )}
      <ModelFold
        slot="price-tier-section"
        expanded={showTiers}
        onExpandedChange={setShowTiers}
        label={
          tiers.length > 0
            ? t('settings.model.priceTiersCount', { count: tiers.length })
            : t('settings.model.priceTiers')
        }
      >
        <PriceTierEditor
          tiers={tiers}
          onChange={(next) => {
            setTiers(next)
            setDirty(true)
          }}
        />
      </ModelFold>
      {isChatDomain && (
        <ModelFold
          slot="capability-overrides"
          expanded={showCaps}
          onExpandedChange={setShowCaps}
          label={t('settings.model.capabilities')}
        >
          <div className="m-model-page__overrides">
            {derivedCapabilities !== null && Object.keys(derivedCapabilities).length > 0 ? (
              <div data-slot="derived-capabilities-banner" className="m-model-page__derived-banner">
                <div className="m-model-page__derived-head">
                  <span className="m-model-page__derived-title">
                    {t('settings.model.derivedBannerTitle')}
                    <Badge size="sm" tone="accent">
                      {capabilitySource === 'models_dev' ? 'models.dev' : 'L2'}
                    </Badge>
                  </span>
                  <Button
                    data-slot="clear-derived-caps-btn"
                    variant="ghost"
                    size="sm"
                    onPress={clearDerivedCapabilities}
                  >
                    {t('settings.model.clearDerivedCaps')}
                  </Button>
                </div>
                <div className="m-model-page__derived-tags">
                  {describeDerivedCapabilities(derivedCapabilities, t).map((tag) => (
                    <Badge key={tag} size="sm" tone="neutral">
                      {tag}
                    </Badge>
                  ))}
                </div>
              </div>
            ) : (
              <p data-slot="derived-capabilities-empty" className="m-model-page__muted">
                {t('settings.model.derivedBannerEmpty')}
              </p>
            )}
            <SettingsRow label={t('settings.model.thinkingStyle')}>
              <SettingsSelect
                ariaLabel={t('settings.model.thinkingStyle')}
                value={thinkingStyle}
                options={[
                  {
                    value: AUTO_THINKING_STYLE,
                    label: caps?.thinking_style
                      ? `${t('settings.model.thinkingStyle.auto')} (${t(`settings.model.thinkingStyle.${caps.thinking_style}`)})`
                      : t('settings.model.thinkingStyle.auto'),
                  },
                  ...THINKING_STYLES.map((style) => ({
                    value: style,
                    label: t(`settings.model.thinkingStyle.${style}`),
                  })),
                ]}
                onChange={(next) => {
                  setThinkingStyle(next as ThinkingStyleSelection)
                  setDirty(true)
                }}
                size="sm"
              />
            </SettingsRow>
            <CapabilityTriRow
              label={t('settings.model.capThinking')}
              value={capThinking}
              onChange={(value) => {
                setCapThinking(value)
                setDirty(true)
              }}
            />
            <CapabilityTriRow
              label={t('settings.model.capThinkingOff')}
              value={capThinkingOff}
              onChange={(value) => {
                setCapThinkingOff(value)
                setDirty(true)
              }}
            />
            <CheckboxGroup
              data-slot="effort-whitelist"
              label={t('settings.model.supportedEfforts')}
              orientation="horizontal"
              value={efforts}
              onChange={(next) => {
                // Rebuild from the ladder so the stored array stays in
                // ascending order -- the median coercion ranks on position.
                setEfforts(EFFORT_LADDER.filter((tier) => next.includes(tier)))
                effortsDirty.current = true
                setDirty(true)
              }}
            >
              {EFFORT_LADDER.map((tier) => (
                <Checkbox key={tier} value={tier}>
                  {t(`toolbar.thinking.${tier}`)}
                </Checkbox>
              ))}
            </CheckboxGroup>
            <SettingsRow label={t('settings.model.defaultEffort')}>
              <SettingsSelect
                ariaLabel={t('settings.model.defaultEffort')}
                value={defaultEffort}
                options={[
                  {
                    value: AUTO_DEFAULT_EFFORT,
                    label:
                      caps?.default_effort && profile?.capability_overrides?.default_effort === undefined
                        ? t('settings.model.defaultEffortAuto', {
                            value: t(`toolbar.thinking.${caps.default_effort}`),
                          })
                        : t('settings.model.defaultEffortAutoPlain'),
                  },
                  {
                    value: NONE_DEFAULT_EFFORT,
                    label: t('settings.model.defaultEffortNone'),
                  },
                  ...Array.from(
                    new Set<ThinkingEffort>([
                      ...efforts,
                      ...(defaultEffort !== AUTO_DEFAULT_EFFORT && defaultEffort !== NONE_DEFAULT_EFFORT
                        ? [defaultEffort]
                        : []),
                    ]),
                  ).map((tier) => ({ value: tier, label: t(`toolbar.thinking.${tier}`) })),
                ]}
                onChange={(next) => {
                  setDefaultEffort(next as DefaultEffortSelection)
                  setDirty(true)
                }}
              />
            </SettingsRow>
            {defaultEffortConflict && effectiveDefaultEffort !== null && (
              <Alert data-slot="default-effort-conflict" tone="danger" shouldAnnounce>
                {t('settings.model.defaultEffortConflict', {
                  value: t(`toolbar.thinking.${effectiveDefaultEffort}`),
                })}
              </Alert>
            )}
            <CapabilityTriRow
              label={t('settings.model.capTemperature')}
              value={capTemperature}
              onChange={(value) => {
                setCapTemperature(value)
                setDirty(true)
              }}
            />
            <CapabilityTriRow
              label={t('settings.model.capTopP')}
              value={capTopP}
              onChange={(value) => {
                setCapTopP(value)
                setDirty(true)
              }}
            />
            <CapabilityTriRow
              label={t('settings.model.capTools')}
              value={capTools}
              onChange={(value) => {
                setCapTools(value)
                setDirty(true)
              }}
            />
            <SettingsRow label={t('settings.model.deferredToolMode')}>
              <SettingsSelect
                ariaLabel={t('settings.model.deferredToolMode')}
                value={deferredToolMode}
                options={[
                  {
                    value: AUTO_DEFERRED_TOOL_MODE,
                    label: caps?.deferred_tool_mode
                      ? `${t('settings.model.deferredToolMode.auto')} (${t(`settings.model.deferredToolMode.${caps.deferred_tool_mode}`)})`
                      : t('settings.model.deferredToolMode.auto'),
                  },
                  ...DEFERRED_TOOL_MODES.map((mode) => ({
                    value: mode,
                    label: t(`settings.model.deferredToolMode.${mode}`),
                  })),
                ]}
                onChange={(next) => {
                  setDeferredToolMode(next as DeferredToolModeSelection)
                  setDirty(true)
                }}
                size="sm"
              />
            </SettingsRow>
            <CapabilityTriRow
              label={t('settings.model.capFast')}
              value={capFast}
              onChange={(value) => {
                setCapFast(value)
                setDirty(true)
              }}
            />
            {capFast !== 'off' && (
              <TextField
                label={t('settings.model.fastModeBetaHeader')}
                description={t('settings.model.fastModeBetaHeaderHint')}
                name={`modelFastBetaHeader-${modelId}`}
                value={fastBetaHeader}
                placeholder="fast-mode-2026-02-01"
                onChange={(next) => {
                  setFastBetaHeader(next)
                  fastBetaDirty.current = true
                  setDirty(true)
                }}
              />
            )}
            <CapabilityTriRow
              label={t('settings.model.capVerbosity')}
              value={capVerbosity}
              onChange={(value) => {
                setCapVerbosity(value)
                setDirty(true)
              }}
            />
            <CapabilityTriRow
              label={t('settings.model.capRemoteCompaction')}
              value={capRemoteCompaction}
              onChange={(value) => {
                setCapRemoteCompaction(value)
                setDirty(true)
              }}
            />
            <CapabilityTriRow
              label={t('settings.model.capResponsesLite')}
              value={capResponsesLite}
              onChange={(value) => {
                setCapResponsesLite(value)
                setDirty(true)
              }}
            />
            <SettingsRow label={t('settings.model.interleavedReasoning')}>
              <SettingsSelect
                ariaLabel={t('settings.model.interleavedReasoning')}
                value={interleavedField}
                options={[
                  {
                    value: AUTO_INTERLEAVED,
                    label: caps?.interleaved_reasoning_field
                      ? `${t('settings.model.interleavedReasoning.auto')} (${caps.interleaved_reasoning_field})`
                      : t('settings.model.interleavedReasoning.auto'),
                  },
                  {
                    value: NONE_INTERLEAVED,
                    label: t('settings.model.interleavedReasoning.none'),
                  },
                  {
                    value: 'reasoning_content',
                    label: t('settings.model.interleavedReasoning.reasoning_content'),
                  },
                  {
                    value: 'reasoning_details',
                    label: t('settings.model.interleavedReasoning.reasoning_details'),
                  },
                ]}
                onChange={(next) => {
                  setInterleavedField(next as InterleavedSelection)
                  setDirty(true)
                }}
                size="sm"
              />
            </SettingsRow>
            <TextField
              label={t('settings.model.imageTokenEstimate')}
              description={t('settings.model.imageTokenEstimateHint')}
              name={`modelImageTokenEstimate-${modelId}`}
              inputMode="numeric"
              value={imageTokenEstimate}
              placeholder={String(caps?.image_token_estimate ?? 1600)}
              onChange={(next) => {
                setImageTokenEstimate(next)
                setDirty(true)
              }}
            />
            <TextField
              label={t('settings.model.fileTokenEstimate')}
              description={t('settings.model.fileTokenEstimateHint')}
              name={`modelFileTokenEstimate-${modelId}`}
              inputMode="numeric"
              value={fileTokenEstimate}
              placeholder={String(caps?.file_token_estimate ?? 8000)}
              onChange={(next) => {
                setFileTokenEstimate(next)
                setDirty(true)
              }}
            />
            <CheckboxGroup
              data-slot="supported-cache-ttls"
              label={t('settings.model.supportedCacheTtls')}
              orientation="horizontal"
              value={cacheTtls}
              onChange={(next) => {
                setCacheTtls(CACHE_TTLS.filter((ttl) => next.includes(ttl)))
                cacheTtlsDirty.current = true
                setDirty(true)
              }}
            >
              {CACHE_TTLS.map((ttl) => (
                <Checkbox key={ttl} value={ttl}>
                  {t(`settings.cacheTtl.${ttl}`)}
                </Checkbox>
              ))}
            </CheckboxGroup>
            <CheckboxGroup
              data-slot="readable-mimes"
              label={t('settings.model.readableMimes')}
              orientation="horizontal"
              value={mimes}
              onChange={(next) => {
                setMimes(READABLE_MIMES.filter((mime) => next.includes(mime)))
                mimesDirty.current = true
                setDirty(true)
              }}
            >
              {READABLE_MIMES.map((mime) => (
                <Checkbox key={mime} value={mime}>
                  {mime}
                </Checkbox>
              ))}
            </CheckboxGroup>
            <p data-slot="capabilities-hint" className="m-model-page__muted">
              {t('settings.model.capabilitiesHint')}
            </p>
            <Button variant="ghost" size="sm" onPress={resetOverrides}>
              {t('settings.model.capReset')}
            </Button>
          </div>
        </ModelFold>
      )}
    </div>
  )

  /**
   * What is different about reaching this model *here*.
   *
   * Almost nothing usually, which is why it is one switch and four fields
   * rather than a copy of the form above. A relay that resells at its own
   * margin is the case it exists for; everything else is the model's, and
   * saying so twice is how the two come to disagree.
   */
  const overrideTierSection = (
    <ModelFold
      slot="override-price-tier-section"
      expanded={showOverrideTiers}
      onExpandedChange={setShowOverrideTiers}
      label={
        overrideTiers.length > 0
          ? t('settings.model.priceTiersCount', { count: overrideTiers.length })
          : t('settings.model.priceTiers')
      }
    >
      <PriceTierEditor
        namePrefix="modelOverride"
        tiers={overrideTiers}
        onChange={(next) => {
          setOverrideTiers(next)
          setDirty(true)
        }}
      />
    </ModelFold>
  )

  const domainOptions = useMemo(
    () =>
      EDITABLE_DOMAINS.map((domain) => ({
        value: domain,
        label: t(`settings.models.domain.${domain}`),
      })),
    [t],
  )
  const protocolOptions = useMemo(() => {
    const candidates = PROTOCOLS_BY_DOMAIN[capabilityDomain] ?? PROTOCOLS_BY_DOMAIN.chat
    return [
      { value: AUTO_PROTOCOL, label: t('settings.model.protocolAuto') },
      ...candidates.map((proto) => ({ value: proto, label: proto })),
    ]
  }, [capabilityDomain, t])

  const providerSection = (
    <SettingsGroup headingLevel={3} heading={t('settings.model.sectionThisProvider')}>
      <SettingsRow label={t('settings.model.protocolOverride')}>
        <SettingsSelect
          ariaLabel={t('settings.model.protocolOverride')}
          value={protocolOptions.some((o) => o.value === protocolOverride) ? protocolOverride : AUTO_PROTOCOL}
          options={protocolOptions}
          onChange={(next) => {
            setProtocolOverride(next)
            setDirty(true)
          }}
        />
      </SettingsRow>
      <SettingsRow label={t('settings.model.overridePricing')} description={t('settings.model.overridePricingHint')}>
        <Switch
          isSelected={overridesPricing}
          onChange={(next) => {
            setOverridesPricing(next)
            setDirty(true)
          }}
        />
      </SettingsRow>
      {overridesPricing &&
        (
          [
            ['overrideInput', t('settings.model.inputPrice'), overrideInput, setOverrideInput],
            ['overrideOutput', t('settings.model.outputPrice'), overrideOutput, setOverrideOutput],
            ['overrideCache', t('settings.model.cachePrice'), overrideCache, setOverrideCache],
            ['overrideCacheWrite', t('settings.model.cacheWritePrice'), overrideCacheWrite, setOverrideCacheWrite],
            ...((caps?.supported_cache_ttls?.includes('1h') ?? false) || overrideCacheWrite1h.trim() !== ''
              ? ([
                  [
                    'overrideCacheWrite1h',
                    t('settings.model.cacheWrite1hPrice'),
                    overrideCacheWrite1h,
                    setOverrideCacheWrite1h,
                  ],
                ] as const)
              : []),
          ] as const
        ).map(([field, label, value, setValue]) => (
          <SettingsRow key={field} label={label}>
            <TextField
              isInvalid={invalidPrices.has(field)}
              ref={priceRefs[field]}
              name={`modelOverride-${field}-${modelId}`}
              inputMode="decimal"
              value={value}
              onChange={(event) => {
                setValue(event)
                setDirty(true)
              }}
            />
          </SettingsRow>
        ))}
      {overridesPricing && overrideTierSection}
    </SettingsGroup>
  )

  const handleApplyModelsDevPatch = useCallback((patch: ModelsDevFormPatch) => {
    if (patch.contextWindow !== undefined) setContextWindow(patch.contextWindow)
    if (patch.compactThreshold !== undefined) setCompactThreshold(patch.compactThreshold)
    if (patch.maxOutput !== undefined) setMaxOutput(patch.maxOutput)
    if (patch.derivedCapabilities !== undefined) {
      setDerivedCapabilities(patch.derivedCapabilities)
      setCapabilitySource(patch.capabilitySource ?? 'models_dev')
    }
    if (patch.prices) {
      const nextInput = patch.prices.input_price ?? ''
      const nextOutput = patch.prices.output_price ?? ''
      const nextCacheRead = patch.prices.cache_read_price ?? ''
      const nextCacheWrite = patch.prices.cache_write_price ?? ''
      if (patch.priceTarget === 'override') {
        setOverrideInput(nextInput)
        setOverrideOutput(nextOutput)
        setOverrideCache(nextCacheRead)
        setOverrideCacheWrite(nextCacheWrite)
      } else {
        setInputPrice(nextInput)
        setOutputPrice(nextOutput)
        setCachePrice(nextCacheRead)
        setCacheWritePrice(nextCacheWrite)
      }
    }
    if (patch.pricingTiers) {
      const drafts = tiersFrom(patch.pricingTiers)
      if (patch.priceTarget === 'override') {
        setOverrideTiers(drafts)
        setShowOverrideTiers(drafts.length > 0)
      } else {
        setTiers(drafts)
        setShowTiers(drafts.length > 0)
      }
    }
    setInvalidLimits(new Set())
    setInvalidPrices(new Set())
    setPriceError(null)
    setDirty(true)
  }, [])

  return (
    <SettingsPage
      title={profileName || modelId}
      subtitle={profileName && profileName !== modelId ? modelId : undefined}
      actions={
        isChatDomain ? (
          <Button
            data-slot="model-fetch-models-dev-btn"
            size="sm"
            variant="secondary"
            icon={<CloudDownload />}
            onPress={() => setModelsDevOpen(true)}
          >
            {t('settings.modelsDev.fetchButton')}
          </Button>
        ) : undefined
      }

      footer={
        <>
          <Button onPress={() => void handleSave()} isPending={saving}>
            {t('common.save')}
          </Button>
          {onDelete && (
            <Button variant="destructive" onPress={() => void handleDelete()} isPending={deleting}>
              {t('common.delete')}
            </Button>
          )}
          {saved && <SavedHint data-slot="model-config-saved" />}
          <div data-slot="model-config-footer-spacer" className="m-model-page__spacer" />
          {priceError && (
            <Alert data-slot="model-config-error" tone="danger" shouldAnnounce>
              {priceError}
            </Alert>
          )}
        </>
      }
    >
      <SettingsGroup headingLevel={3} heading={t('settings.model.sectionProfile')}>
        <SettingsRow label={t('settings.model.useProfile')} description={sharedNote}>
          <SettingsSelect
            ariaLabel={t('settings.model.useProfile')}
            value={profileId ?? NEW_PROFILE}
            options={profileOptions}
            onChange={handleProfileChange}
          />
        </SettingsRow>
        <SettingsRow label={t('settings.model.profileName')}>
          <TextField
            name={`modelProfileName-${modelId}`}
            value={profileName}
            onChange={(event) => {
              setProfileName(event)
              setDirty(true)
            }}
          />
        </SettingsRow>
        <SettingsRow label={t('settings.model.capabilityDomain')}>
          <SettingsSelect
            ariaLabel={t('settings.model.capabilityDomain')}
            value={capabilityDomain}
            options={domainOptions}
            onChange={(next) => {
              setCapabilityDomain(next as CapabilityDomain)
              setProtocolOverride(AUTO_PROTOCOL)
              setDirty(true)
            }}
          />
        </SettingsRow>
      </SettingsGroup>
      {form}
      {providerSection}
      {modelsDevOpen && (
        <ModelsDevFillDrawer
          isOpen={modelsDevOpen}
          onOpenChange={setModelsDevOpen}
          providerId={providerId}
          modelId={modelId}
          current={{
            contextWindow,
            compactThreshold,
            maxOutput,
            inputDraft: inputPrice,
            outputDraft: outputPrice,
            cacheReadDraft: cachePrice,
            cacheWriteDraft: cacheWritePrice,
            pricingTiersCount: tiers.length,
            overridesPricing,
            overrideInputDraft: overrideInput,
            overrideOutputDraft: overrideOutput,
            overrideCacheReadDraft: overrideCache,
            overrideCacheWriteDraft: overrideCacheWrite,
            overrideTiersCount: overrideTiers.length,
            currentCaps: caps,
          }}
          onApply={handleApplyModelsDevPatch}
        />
      )}
    </SettingsPage>
  )
}

/**
 * One model, as one provider serves it.
 *
 * Fetched by id rather than handed down, so this page is the same whether it
 * was opened from the provider page or landed on after a reload. The profile
 * list comes with it, because pointing this model at an existing description —
 * the thing that stops a second provider repeating the first — is a choice
 * between all of them.
 */
export function ModelPage({
  providerId,
  modelId,
  apiFormat,
  onSaved,
  onDeleted,
  confirm,
}: {
  providerId: string
  modelId: string
  apiFormat: string
  onSaved: () => void
  onDeleted: () => void
  confirm: ConfirmFn
}) {
  const { t } = useTranslation()
  const [existing, setExisting] = useState<ModelConfigInfoResponse | null>(null)
  const [profiles, setProfiles] = useState<ModelProfileInfoResponse[]>([])
  const [loading, setLoading] = useState(true)
  // A failed read is not "this model has no settings yet": drawn as the empty
  // editor, saving it would replace the real row with defaults.
  const [loadError, setLoadError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setLoadError(null)
    void Promise.all([
      api.modelConfigs.get({ provider_id: providerId, model_id: modelId }),
      api.modelConfigs.listProfiles(),
    ])
      .then(([config, list]) => {
        if (cancelled) return
        setExisting(config)
        setProfiles(list)
      })
      .catch((error: unknown) => {
        if (!cancelled) setLoadError(String(error))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [providerId, modelId, attempt])

  if (loading) return <SettingsSkeleton />
  if (loadError !== null) {
    return (
      <SettingsPage title={modelId}>
        <Alert
          tone="danger"
          shouldAnnounce
          heading={t('settings.model.loadError')}
          actions={
            <Button size="sm" variant="secondary" onPress={() => setAttempt((n) => n + 1)}>
              {t('common.retry')}
            </Button>
          }
        >
          {loadError}
        </Alert>
      </SettingsPage>
    )
  }

  return (
    <ModelConfigEditor
      key={`${providerId}/${modelId}`}
      providerId={providerId}
      modelId={modelId}
      apiFormat={apiFormat}
      existing={existing ?? undefined}
      profiles={profiles}
      confirm={confirm}
      onSave={async (input) => {
        const saved = await api.modelConfigs.set(input)
        setExisting(saved)
        setProfiles(await api.modelConfigs.listProfiles())
        onSaved()
      }}
      onDelete={
        existing
          ? async () => {
              await api.modelConfigs.delete({ id: existing.id })
              onDeleted()
            }
          : undefined
      }
    />
  )
}
