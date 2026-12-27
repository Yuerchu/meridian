import type { TFunction } from 'i18next'
import type { ProviderCapabilitiesInfoResponse, ProviderCapabilityOverrides, ReadableMime } from '@/types'

/**
 * What the model editor can say about a model's capabilities, and how much room
 * a conversation gets inside its window.
 *
 * Pure, and lifted out of the panel so the one number that has to agree with
 * the backend can be tested against it directly.
 */

/**
 * Capability overrides are tri-state on purpose. A plain checkbox cannot express
 * "inherit", so the first save would pin every capability to its current value
 * and the model would stop receiving catalog updates forever.
 */
export type Tri = 'auto' | 'on' | 'off'

export function triFrom(value: boolean | undefined): Tri {
  return value === undefined ? 'auto' : value ? 'on' : 'off'
}

export function triTo(tri: Tri): boolean | undefined {
  return tri === 'auto' ? undefined : tri === 'on'
}

/**
 * The latest a conversation can start compacting and still have room to answer.
 *
 * Mirrors `safe_threshold` in `src-tauri/crates/core/src/agent/tokenizer.rs`, which is the
 * authority — it clamps whatever is stored here, so the two disagreeing costs a
 * misleading number in this form rather than a broken turn. The old default was
 * a flat 90% of the window, which ignored output entirely: on a model that
 * advertises 128k of output against a 256k window it reserved nothing, and the
 * request the threshold permitted was one the provider had to refuse.
 *
 * Both limits are required. An unknown output ceiling used to reserve nothing
 * (`maxOutput ?? 0`), which suggested a threshold for a reply of zero tokens —
 * a number the backend never computes, since it refuses a turn whose ceiling
 * nobody knows. With either unknown there is no suggestion: the field stays
 * blank and is asked for at save.
 */
export function safeThreshold(contextWindow: number, maxOutput: number): number {
  const reserve = Math.min(maxOutput, 32000)
  const headroom = Math.min(Math.floor(contextWindow / 20), 8000)
  const ratioCap = Math.floor((contextWindow * 85) / 100)
  return Math.max(Math.min(contextWindow - reserve - headroom, ratioCap), Math.floor(contextWindow / 2))
}

/**
 * A token count as typed, or `undefined` when it is not one.
 *
 * Strict on purpose. `parseInt` reads `12k` as 12 and `abc` as NaN, and the old
 * `|| 128000` turned the second into a window nobody chose — a model parameter
 * with a default hardcoded in the form, which the backend refuses to do too.
 * Unreadable input is refused at save instead.
 */
export function parseTokenCount(raw: string): number | undefined {
  const text = raw.trim()
  if (!/^\d+$/.test(text)) return undefined
  const n = Number(text)
  return Number.isSafeInteger(n) && n > 0 ? n : undefined
}

function formatBool(value: boolean | undefined, t: TFunction, noValue: string): string {
  if (value === undefined) return noValue
  return value ? t('settings.model.capOn') : t('settings.model.capOff')
}

function formatMimeSummary(mimes: readonly ReadableMime[] | undefined, noValue: string): string {
  if (!mimes || mimes.length === 0) return noValue
  const hasImage = mimes.some((m) => m.startsWith('image/'))
  const hasPdf = mimes.includes('application/pdf')
  const parts: string[] = []
  if (hasImage) parts.push('image')
  if (hasPdf) parts.push('pdf')
  return parts.length > 0 ? parts.join(', ') : mimes.join(', ')
}

function formatFastHeaders(headers: Record<string, string> | undefined): string {
  if (!headers) return ''
  const entries = Object.entries(headers)
  if (entries.length === 0) return ''
  return entries.map(([k, v]) => `${k}: ${v}`).join(', ')
}

/** Compact badges describing an L2 derived capability patch. */
export function describeDerivedCapabilities(
  patch: ProviderCapabilityOverrides | null | undefined,
  t: TFunction,
): string[] {
  if (!patch) return []
  const items: string[] = []
  if (patch.supports_thinking === true) {
    const styleLabel = patch.thinking_style
      ? t(`settings.model.thinkingStyle.${patch.thinking_style}`)
      : t('settings.model.capOn')
    const efforts =
      patch.supported_efforts && patch.supported_efforts.length > 0 ? ` (${patch.supported_efforts.join('/')})` : ''
    items.push(`${t('settings.model.capThinking')}: ${styleLabel}${efforts}`)
  } else if (patch.supports_thinking === false) {
    items.push(`${t('settings.model.capThinking')}: ${t('settings.model.capOff')}`)
  }
  if (patch.supports_temperature !== undefined) {
    items.push(
      `${t('settings.model.capTemperature')}: ${patch.supports_temperature ? t('settings.model.capOn') : t('settings.model.capOff')}`,
    )
  }
  if (patch.supports_fast === true) {
    const hdr = formatFastHeaders(patch.fast_mode_headers)
    items.push(hdr ? `${t('settings.model.capFast')} (${hdr})` : t('settings.model.capFast'))
  }
  if (patch.supports_tools === true) {
    items.push(t('settings.model.capTools'))
  }
  if (patch.interleaved_reasoning_field) {
    items.push(patch.interleaved_reasoning_field)
  }
  if (patch.readable_mime_types && patch.readable_mime_types.length > 0) {
    items.push(formatMimeSummary(patch.readable_mime_types, ''))
  }
  return items
}

export interface CapabilityDiffRow {
  key: string
  label: string
  current: string
  proposed: string
  changed: boolean
}

/** Structured diff rows comparing current effective capabilities with proposed L2 derived capabilities. */
export function buildCapabilityDiffRows(
  current: ProviderCapabilitiesInfoResponse | null,
  proposed: ProviderCapabilityOverrides | null,
  t: TFunction,
  noValue: string,
): CapabilityDiffRow[] {
  if (!proposed) return []
  const rows: CapabilityDiffRow[] = []

  if (proposed.thinking_style !== undefined) {
    const cur = current?.thinking_style ? t(`settings.model.thinkingStyle.${current.thinking_style}`) : noValue
    const prop = t(`settings.model.thinkingStyle.${proposed.thinking_style}`)
    rows.push({
      key: 'thinking_style',
      label: t('settings.model.thinkingStyle'),
      current: cur,
      proposed: prop,
      changed: current?.thinking_style !== proposed.thinking_style,
    })
  }
  if (proposed.supports_thinking !== undefined) {
    rows.push({
      key: 'supports_thinking',
      label: t('settings.model.capThinking'),
      current: formatBool(current?.supports_thinking, t, noValue),
      proposed: formatBool(proposed.supports_thinking, t, noValue),
      changed: current?.supports_thinking !== proposed.supports_thinking,
    })
  }
  if (proposed.supports_thinking_off !== undefined) {
    rows.push({
      key: 'supports_thinking_off',
      label: t('settings.model.capThinkingOff'),
      current: formatBool(current?.supports_thinking_off, t, noValue),
      proposed: formatBool(proposed.supports_thinking_off, t, noValue),
      changed: current?.supports_thinking_off !== proposed.supports_thinking_off,
    })
  }
  if (proposed.supported_efforts !== undefined) {
    const curEfforts = current?.supported_efforts ?? []
    const propEfforts = proposed.supported_efforts
    rows.push({
      key: 'supported_efforts',
      label: t('settings.model.supportedEfforts'),
      current: curEfforts.length > 0 ? curEfforts.join(', ') : noValue,
      proposed: propEfforts.length > 0 ? propEfforts.join(', ') : noValue,
      changed: JSON.stringify(curEfforts) !== JSON.stringify(propEfforts),
    })
  }
  if (proposed.supports_temperature !== undefined) {
    rows.push({
      key: 'supports_temperature',
      label: t('settings.model.capTemperature'),
      current: formatBool(current?.supports_temperature, t, noValue),
      proposed: formatBool(proposed.supports_temperature, t, noValue),
      changed: current?.supports_temperature !== proposed.supports_temperature,
    })
  }
  if (proposed.supports_tools !== undefined) {
    rows.push({
      key: 'supports_tools',
      label: t('settings.model.capTools'),
      current: formatBool(current?.supports_tools, t, noValue),
      proposed: formatBool(proposed.supports_tools, t, noValue),
      changed: current?.supports_tools !== proposed.supports_tools,
    })
  }
  if (proposed.supports_fast !== undefined) {
    const curHdr = formatFastHeaders(current?.fast_mode_headers)
    const propHdr = formatFastHeaders(proposed.fast_mode_headers)
    const curFast = formatBool(current?.supports_fast, t, noValue) + (curHdr ? ` (${curHdr})` : '')
    const propFast = formatBool(proposed.supports_fast, t, noValue) + (propHdr ? ` (${propHdr})` : '')
    rows.push({
      key: 'supports_fast',
      label: t('settings.model.capFast'),
      current: curFast,
      proposed: propFast,
      changed:
        current?.supports_fast !== proposed.supports_fast ||
        JSON.stringify(current?.fast_mode_headers ?? {}) !== JSON.stringify(proposed.fast_mode_headers ?? {}),
    })
  }
  if (proposed.interleaved_reasoning_field !== undefined) {
    const cur = current?.interleaved_reasoning_field ?? noValue
    const prop = proposed.interleaved_reasoning_field ?? noValue
    rows.push({
      key: 'interleaved_reasoning_field',
      label: t('settings.model.interleavedReasoning'),
      current: cur,
      proposed: prop,
      changed: (current?.interleaved_reasoning_field ?? null) !== (proposed.interleaved_reasoning_field ?? null),
    })
  }
  if (proposed.readable_mime_types !== undefined) {
    const curMimes = current?.readable_mime_types ?? []
    const propMimes = proposed.readable_mime_types
    rows.push({
      key: 'readable_mime_types',
      label: t('settings.model.readableMimes'),
      current: formatMimeSummary(curMimes, noValue),
      proposed: formatMimeSummary(propMimes, noValue),
      changed: JSON.stringify(curMimes) !== JSON.stringify(propMimes),
    })
  }

  return rows
}
