import { describe, expect, it } from 'vitest'

import { allowedEfforts, requireSupportedThinkingLevel } from './thinking'
import type { ProviderCapabilitiesInfoResponse, ThinkingEffort } from '@/types'

function caps(supported: ThinkingEffort[] = []): ProviderCapabilitiesInfoResponse {
  return {
    supports_tools: true,
    supports_streaming_tools: true,
    supports_thinking: true,
    supports_thinking_off: true,
    readable_mime_types: ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'application/pdf'],
    max_context_tokens: 200_000,
    max_output_tokens: 64_000,
    supports_temperature: true,
    supports_top_p: true,
    max_temperature: 2,
    thinking_style: 'effort_only',
    supported_efforts: supported,
    default_effort: null,
    supports_fast: false,
    supports_verbosity: false,
    default_verbosity: null,
    server_tools: [],
    supported_cache_ttls: [],
    default_cache_ttl: null,
    default_cache_ttl_secs: null,
    image_token_estimate: null,
    file_token_estimate: null,
  }
}

describe('allowedEfforts', () => {
  it('exposes no effort tiers when capabilities have not loaded', () => {
    expect(allowedEfforts(null)).toEqual([])
  })

  it('keeps ladder order regardless of the order the backend sent', () => {
    expect(allowedEfforts(caps(['max', 'low', 'high']))).toEqual(['low', 'high', 'max'])
  })

  it('returns nothing for a model with no effort control', () => {
    expect(allowedEfforts(caps([]))).toEqual([])
  })
})

describe('requireSupportedThinkingLevel', () => {
  it('passes model-independent levels through', () => {
    const haiku = caps()
    expect(requireSupportedThinkingLevel('default', haiku)).toBe('default')
    expect(requireSupportedThinkingLevel('off', haiku)).toBe('off')
  })

  it('rejects off when the model cannot disable thinking', () => {
    const gemini = { ...caps(['low', 'medium', 'high']), supports_thinking_off: false }
    expect(() => requireSupportedThinkingLevel('off', gemini)).toThrow('does not support disabling thinking')
  })

  it('keeps a supported tier', () => {
    expect(requireSupportedThinkingLevel('xhigh', caps(['low', 'medium', 'high', 'xhigh', 'max']))).toBe('xhigh')
  })

  it('rejects unsupported tiers instead of selecting a substitute', () => {
    expect(() => requireSupportedThinkingLevel('max', caps(['low', 'medium', 'high', 'xhigh']))).toThrow(
      "does not support thinking effort 'max'",
    )
    expect(() => requireSupportedThinkingLevel('max', caps([]))).toThrow("does not support thinking effort 'max'")
  })

  it('rejects explicit tiers when capabilities are unavailable', () => {
    expect(requireSupportedThinkingLevel('default', null)).toBe('default')
    expect(() => requireSupportedThinkingLevel('max', null)).toThrow('model capabilities are unavailable')
  })
})
