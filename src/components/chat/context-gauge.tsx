import './context-gauge.css'
import { useState } from 'react'
import { DialogTrigger, Dialog as PopoverDialog, Button as PopoverButton } from 'react-aria-components'
import { Popover } from '@/components/yuerchu-ui/components/popover/popover'
import { useTranslation } from 'react-i18next'
import { ChevronDown, TriangleAlert } from '@keyline-icons/react/two-tone'

import { Button } from '@/components/yuerchu-ui/components/button/button'
import { ProgressCircle } from '@/components/yuerchu-ui/components/progress-circle/progress-circle'
import { Tooltip, TooltipTrigger } from '@/components/yuerchu-ui/components/tooltip/tooltip'
import { ErrorAlert } from '@/components/ui/error-alert'

import type { AcpUsage } from '@/hooks/use-acp-config'
import type { ContextInfo } from '@/hooks/use-context-info'
import type { ContextTokenBreakdownResponse } from '@/types'

function formatCompactTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`
  return tokens.toLocaleString()
}

function formatPercent(value: number, total: number): string {
  if (total <= 0) return '0.0%'
  return `${((value / total) * 100).toFixed(1)}%`
}

interface BreakdownCategory {
  key: 'messages' | 'system_prompt' | 'system_tools' | 'sub_agents' | 'skills' | 'plugins' | 'rules'
  labelKey: string
  tokens: number
  alwaysShow?: boolean
}

function categoriesOf(breakdown: ContextTokenBreakdownResponse): BreakdownCategory[] {
  return [
    { key: 'messages', labelKey: 'chat.context.category.messages', tokens: breakdown.messages, alwaysShow: true },
    {
      key: 'system_prompt',
      labelKey: 'chat.context.category.systemPrompt',
      tokens: breakdown.system_prompt,
      alwaysShow: true,
    },
    {
      key: 'system_tools',
      labelKey: 'chat.context.category.systemTools',
      tokens: breakdown.system_tools,
      alwaysShow: true,
    },
    { key: 'sub_agents', labelKey: 'chat.context.category.subAgents', tokens: breakdown.sub_agents },
    { key: 'skills', labelKey: 'chat.context.category.skills', tokens: breakdown.skills },
    { key: 'plugins', labelKey: 'chat.context.category.plugins', tokens: breakdown.plugins },
    { key: 'rules', labelKey: 'chat.context.category.rules', tokens: breakdown.rules },
  ]
}

interface ContextGaugeProps {
  /** What this app knows about the window; nothing is drawn while loading. */
  context?: ContextInfo
  /** A hosted session: the numbers above are not about it. */
  hosted?: boolean
  /** What the *agent* last said about its own window. Only for a hosted
   *  session, and absent until it has said anything this session. */
  agentUsage?: AcpUsage | null
  /** The model the agent reports, when it has. */
  agentModel?: string | null
  compacting?: boolean
  streaming?: boolean
  onCompact?: () => void
  /** The percentage beside the ring, as the composer's status tab draws it. */
  showPercent?: boolean
}

/**
 * Whether the gauge draws anything for these inputs — a reading, or the
 * failure that stands in for one. The status tab asks, so that a conversation
 * with nothing measured yet has no tab rather than an empty one.
 */
export function hasContextReading({
  context,
  hosted,
  agentUsage,
}: Pick<ContextGaugeProps, 'context' | 'hosted' | 'agentUsage'>): boolean {
  if (!hosted && context?.status === 'unavailable') return true
  return readingOf({ context, hosted, agentUsage }) !== null
}

function readingOf({ context, hosted, agentUsage }: Pick<ContextGaugeProps, 'context' | 'hosted' | 'agentUsage'>) {
  const reading = context?.status === 'ready' ? context.reading : undefined
  const used = hosted ? agentUsage?.used : reading?.estimatedTokens
  const limit = hosted ? agentUsage?.size : reading?.contextLimit
  if (used === undefined || !limit) return null
  if (!hosted && (!reading || reading.messageCount === 0)) return null
  return { reading, used, limit }
}

/**
 * How full the context window is, as a ring with the figures behind it.
 *
 * **A hosted session is measured by the agent or not at all.** Everything this
 * app can compute — the estimate, the limit, the auto-compact countdown, the
 * manual compact button — describes a request it never makes: `session/prompt`
 * carries the newest message and nothing else, so our transcript is not the
 * agent's context, our model is not the one answering, and our summariser would
 * rewrite a history the agent never reads. Shown anyway, that panel was four
 * confident numbers about the wrong conversation.
 *
 * What the agent does report is `used`/`size` on `usage_update`, which is
 * exactly this question asked of the right window. Before it has said anything
 * there is no ring, because the honest reading is that nobody has measured yet.
 */
export function ContextGauge({
  context,
  hosted,
  agentUsage,
  agentModel,
  compacting,
  streaming,
  onCompact,
  showPercent,
}: ContextGaugeProps) {
  const { t } = useTranslation()
  const [messagesExpanded, setMessagesExpanded] = useState(false)

  // The reading failed. Drawn in the dial's place rather than leaving the last
  // numbers up — after a model switch those describe a window this
  // conversation no longer goes into — or, before the first reading, nothing at
  // all, which is what a conversation with nothing in it looks like. There is
  // no "unknown window" reading to draw instead: the backend refuses to size a
  // turn without one, so a failed read is the only way the window goes
  // unknown. The reason is one press away, with the retry beside it.
  if (!hosted && context?.status === 'unavailable') {
    const label = t('chat.context.unavailable')
    return (
      <DialogTrigger>
        <TooltipTrigger>
          <PopoverButton aria-label={label} data-slot="context-gauge-error" className="m-context-gauge__error-trigger">
            <TriangleAlert aria-hidden className="m-context-gauge__error-icon" />
          </PopoverButton>
          <Tooltip>{label}</Tooltip>
        </TooltipTrigger>
        <Popover offset={8} placement="top" className="m-context-gauge__panel-1">
          <PopoverDialog aria-label={t('chat.context.title')}>
            <div className="m-context-gauge__panel-1-body">
              <ErrorAlert title={label} message={context.reason} onRetry={context.retry} />
            </div>
          </PopoverDialog>
        </Popover>
      </DialogTrigger>
    )
  }

  const measured = readingOf({ context, hosted, agentUsage })
  if (!measured) return null
  const { reading, used, limit } = measured

  const ratio = used / limit
  const figures = t('chat.context.tokens', {
    used: used.toLocaleString(),
    limit: limit.toLocaleString(),
  })

  // A delegated run has its own model and its own limit, so the same percentage
  // means a different number of tokens — and the conversation it was started
  // from is one tap away, which is exactly when that gets confusing. Only those
  // two kinds are sub-agents; a hosted session is a peer, and reading any
  // non-empty `agentKind` as "sub-agent" labelled it `子 Agent（Agent）`.
  const subAgent = reading?.agentKind === 'agent' || reading?.agentKind === 'explore'
  const whose = hosted
    ? (agentModel ?? t('chat.context.hostedAgent'))
    : subAgent
      ? t('chat.context.forSubAgent', {
          kind: t(`chat.subAgent.${reading?.agentKind === 'explore' ? 'explore' : 'agent'}`),
          model: reading?.model,
        })
      : reading?.model

  const breakdown = !hosted ? (reading?.breakdown ?? null) : null
  const lastTurnCache = !hosted ? (reading?.lastTurnCache ?? null) : null
  const categories = breakdown ? categoriesOf(breakdown) : []
  const messageSubRows = breakdown
    ? (
        [
          { key: 'user', labelKey: 'chat.context.category.messagesUser', tokens: breakdown.messages_detail.user },
          {
            key: 'assistant',
            labelKey: 'chat.context.category.messagesAssistant',
            tokens: breakdown.messages_detail.assistant,
          },
          { key: 'tool', labelKey: 'chat.context.category.messagesTool', tokens: breakdown.messages_detail.tool },
          { key: 'media', labelKey: 'chat.context.category.messagesMedia', tokens: breakdown.messages_detail.media },
          {
            key: 'summary',
            labelKey: 'chat.context.category.messagesSummary',
            tokens: breakdown.messages_detail.summary,
          },
        ] as const
      ).filter((item) => item.tokens > 0)
    : []

  return (
    // A popover rather than a tooltip. This panel has a button in it, and a
    // tooltip is not a place a button can live: it is announced as a
    // description, it closes when the pointer leaves on the way to what it
    // contains, and nothing in it is reachable from the keyboard.
    <DialogTrigger>
      {/* The compact dial keeps an expanded touch target without making the toolbar taller. */}
      <TooltipTrigger>
        <PopoverButton aria-label={figures} data-percent={showPercent || null} className="m-context-gauge__trigger">
          <span aria-hidden="true">
            <ProgressCircle aria-label={figures} value={used} maxValue={limit} isIndeterminate={compacting} size="sm" />
          </span>
          {showPercent && (
            <span data-slot="context-gauge-percent" className="m-context-gauge__percent">
              {Math.round(ratio * 100)}%
            </span>
          )}
        </PopoverButton>
        <Tooltip>{figures}</Tooltip>
      </TooltipTrigger>
      <Popover offset={8} placement="top" className="m-context-gauge__panel-2">
        <PopoverDialog aria-label={t('chat.context.title')}>
          <div className="m-context-gauge__panel-2-body m-context-gauge__details">
            {compacting && !hosted ? (
              <span data-slot="context-gauge-compacting">{t('chat.compact.inProgress')}</span>
            ) : breakdown ? (
              <>
                <div className="m-context-gauge__header">
                  <div className="m-context-gauge__title-row">
                    <span className="m-context-gauge__title">{t('chat.context.title')}</span>
                    <span data-slot="context-gauge-model" className="m-context-gauge__model">
                      {whose}
                    </span>
                  </div>
                  <div className="m-context-gauge__summary-row">
                    <span className="m-context-gauge__used">
                      {t('chat.context.used', { percent: formatPercent(used, limit) })}
                    </span>
                    <span data-slot="context-gauge-figures" className="m-context-gauge__figures" title={figures}>
                      {formatCompactTokens(used)} / {formatCompactTokens(limit)}
                    </span>
                  </div>
                </div>

                <div className="m-context-gauge__bar" aria-hidden="true">
                  {categories.map((cat) =>
                    cat.tokens > 0 ? (
                      <span
                        key={cat.key}
                        className="m-context-gauge__segment"
                        data-category={cat.key}
                        style={{ flexGrow: cat.tokens }}
                      />
                    ) : null,
                  )}
                  {breakdown.free > 0 && (
                    <span
                      className="m-context-gauge__segment"
                      data-category="free"
                      style={{ flexGrow: breakdown.free }}
                    />
                  )}
                </div>

                <div className="m-context-gauge__list" data-slot="context-gauge-breakdown">
                  {categories
                    .filter((cat) => cat.alwaysShow || cat.tokens > 0)
                    .map((cat) => {
                      const expandable = cat.key === 'messages' && messageSubRows.length > 0
                      if (expandable) {
                        return (
                          <div key={cat.key} className="m-context-gauge__group">
                            <PopoverButton
                              data-slot="context-gauge-messages-toggle"
                              className="m-context-gauge__row m-context-gauge__row--expandable"
                              aria-expanded={messagesExpanded}
                              onPress={() => setMessagesExpanded((open) => !open)}
                            >
                              <span className="m-context-gauge__label">
                                <span className="m-context-gauge__dot" data-category={cat.key} aria-hidden="true" />
                                <span>{t(cat.labelKey)}</span>
                                <ChevronDown
                                  size={12}
                                  aria-hidden="true"
                                  className="m-context-gauge__chevron"
                                  data-expanded={messagesExpanded || undefined}
                                />
                              </span>
                              <span className="m-context-gauge__values">
                                <span className="m-context-gauge__tok">{formatCompactTokens(cat.tokens)}</span>
                                <span className="m-context-gauge__pct">{formatPercent(cat.tokens, limit)}</span>
                              </span>
                            </PopoverButton>
                            {messagesExpanded && (
                              <div className="m-context-gauge__sublist" data-slot="context-gauge-messages-breakdown">
                                {messageSubRows.map((sub) => (
                                  <div key={sub.key} className="m-context-gauge__subrow">
                                    <span className="m-context-gauge__sublabel">{t(sub.labelKey)}</span>
                                    <span className="m-context-gauge__values">
                                      <span className="m-context-gauge__tok">{formatCompactTokens(sub.tokens)}</span>
                                      <span className="m-context-gauge__pct">{formatPercent(sub.tokens, limit)}</span>
                                    </span>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        )
                      }
                      return (
                        <div key={cat.key} className="m-context-gauge__row">
                          <span className="m-context-gauge__label">
                            <span className="m-context-gauge__dot" data-category={cat.key} aria-hidden="true" />
                            <span>{t(cat.labelKey)}</span>
                          </span>
                          <span className="m-context-gauge__values">
                            <span className="m-context-gauge__tok">{formatCompactTokens(cat.tokens)}</span>
                            <span className="m-context-gauge__pct">{formatPercent(cat.tokens, limit)}</span>
                          </span>
                        </div>
                      )
                    })}
                  <div className="m-context-gauge__row m-context-gauge__row--muted">
                    <span className="m-context-gauge__label">
                      <span className="m-context-gauge__dot" data-category="free" aria-hidden="true" />
                      <span>{t('chat.context.category.free')}</span>
                    </span>
                    <span className="m-context-gauge__values">
                      <span className="m-context-gauge__tok">{formatCompactTokens(breakdown.free)}</span>
                      <span className="m-context-gauge__pct">{formatPercent(breakdown.free, limit)}</span>
                    </span>
                  </div>
                </div>

                {lastTurnCache && lastTurnCache.input_tokens > 0 && (
                  <div className="m-context-gauge__cache" data-slot="context-gauge-cache">
                    <div className="m-context-gauge__divider" />
                    <div className="m-context-gauge__bar" aria-hidden="true">
                      {lastTurnCache.cache_read_tokens > 0 && (
                        <span
                          className="m-context-gauge__segment"
                          data-category="cache-hit"
                          style={{ flexGrow: lastTurnCache.cache_read_tokens }}
                        />
                      )}
                      {lastTurnCache.uncached_input_tokens > 0 && (
                        <span
                          className="m-context-gauge__segment"
                          data-category="cache-miss"
                          style={{ flexGrow: lastTurnCache.uncached_input_tokens }}
                        />
                      )}
                    </div>
                    <div className="m-context-gauge__list">
                      <div className="m-context-gauge__row">
                        <span className="m-context-gauge__label">
                          <span className="m-context-gauge__dot" data-category="cache-hit" aria-hidden="true" />
                          <span>{t('chat.context.cacheReused')}</span>
                        </span>
                        <span className="m-context-gauge__values">
                          <span className="m-context-gauge__tok">
                            {formatCompactTokens(lastTurnCache.cache_read_tokens)}
                          </span>
                          <span className="m-context-gauge__pct">
                            {formatPercent(lastTurnCache.cache_read_tokens, lastTurnCache.input_tokens)}
                          </span>
                        </span>
                      </div>
                      <div className="m-context-gauge__row">
                        <span className="m-context-gauge__label">
                          <span className="m-context-gauge__dot" data-category="cache-miss" aria-hidden="true" />
                          <span>{t('chat.context.cacheNew')}</span>
                        </span>
                        <span className="m-context-gauge__values">
                          <span className="m-context-gauge__tok">
                            {formatCompactTokens(lastTurnCache.uncached_input_tokens)}
                          </span>
                          <span className="m-context-gauge__pct">
                            {formatPercent(lastTurnCache.uncached_input_tokens, lastTurnCache.input_tokens)}
                          </span>
                        </span>
                      </div>
                    </div>
                  </div>
                )}

                <div className="m-context-gauge__divider" />
                <div className="m-context-gauge__footer">
                  <span data-slot="context-gauge-messages" className="m-context-gauge__meta">
                    {t('chat.context.messages', { count: reading?.messageCount ?? 0 })}
                  </span>
                  {reading?.autoCompactEnabled && reading.compactBreaker !== 'closed' ? (
                    <span data-slot="context-gauge-breaker" className="m-context-gauge__warning">
                      {t('chat.compact.circuitBreakerOpen')}
                    </span>
                  ) : (
                    reading?.autoCompactEnabled &&
                    reading.autoCompactThreshold > 0 && (
                      <span data-slot="context-gauge-countdown" className="m-context-gauge__meta">
                        {Math.max(0, Math.round((1 - reading.estimatedTokens / reading.autoCompactThreshold) * 100))}%{' '}
                        {t('chat.compact.untilAutoCompact')}
                      </span>
                    )
                  )}
                </div>
                {onCompact && !streaming && (
                  <span className="m-context-gauge__compact">
                    <Button data-slot="context-gauge-compact" variant="ghost" size="sm" onPress={onCompact}>
                      {t('chat.compact.manual')}
                    </Button>
                  </span>
                )}
              </>
            ) : (
              <>
                <span data-slot="context-gauge-model" className="m-context-gauge__model">
                  {whose}
                </span>
                {/* Only for a conversation whose rows *are* the context. A
                  hosted transcript is this app's copy of what the agent said,
                  not what it is carrying. */}
                {!hosted && (
                  <span data-slot="context-gauge-messages">
                    {t('chat.context.messages', { count: reading?.messageCount ?? 0 })}
                  </span>
                )}
                <span data-slot="context-gauge-figures">{figures}</span>
                {hosted ? (
                  // The agent compacts its own history on its own terms, and
                  // this app has no say and no visibility. Saying so beats
                  // leaving a gap where every other conversation has a
                  // countdown.
                  <span data-slot="context-gauge-hosted-compaction" className="m-context-gauge__hosted-note">
                    {t('chat.context.hostedCompaction')}
                  </span>
                ) : (
                  <>
                    {reading?.autoCompactEnabled && reading.compactBreaker !== 'closed' ? (
                      // Before the countdown, and instead of it: "0% until
                      // auto-compact" next to a number that never moves reads as
                      // a bug in the indicator rather than as compaction having
                      // given up.
                      <span data-slot="context-gauge-breaker" className="m-context-gauge__warning">
                        {t('chat.compact.circuitBreakerOpen')}
                      </span>
                    ) : (
                      reading?.autoCompactEnabled &&
                      reading.autoCompactThreshold > 0 && (
                        <span data-slot="context-gauge-countdown">
                          {Math.max(0, Math.round((1 - reading.estimatedTokens / reading.autoCompactThreshold) * 100))}%{' '}
                          {t('chat.compact.untilAutoCompact')}
                        </span>
                      )
                    )}
                    {onCompact && !streaming && (
                      <span className="m-context-gauge__compact">
                        <Button data-slot="context-gauge-compact" variant="ghost" size="sm" onPress={onCompact}>
                          {t('chat.compact.manual')}
                        </Button>
                      </span>
                    )}
                  </>
                )}
              </>
            )}
          </div>
        </PopoverDialog>
      </Popover>
    </DialogTrigger>
  )
}
